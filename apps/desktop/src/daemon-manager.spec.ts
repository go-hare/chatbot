import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DaemonManager,
  buildDaemonEnv,
  parseProbeOutput,
  readDaemonConfigSummary,
  readDaemonOwnerUserId,
  resolveDaemonBinaryPath,
  resolveDaemonConfigPath,
  resolveDaemonOwnerMetaPath,
  resolveDaemonPidFilePath,
  resolveDefaultDaemonWorkdir,
  stripAnsiAndRedactSecrets,
  validateSafeDaemonWorkdir,
  writeDaemonOwnerUserId,
} from './daemon-manager';

describe('daemon-manager helpers', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  function makeExecutable(filePath: string, content = '#!/bin/sh\nexit 0\n'): void {
    mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileSync(filePath, content, 'utf8');
    chmodSync(filePath, 0o755);
  }

  it('resolves daemon binary according to strict precedence order', () => {
    const root = makeTempDir('chatbot-bin-');
    const envBin = path.join(root, 'env', 'chatbot-daemon');
    const resourcesDir = path.join(root, 'resources');
    const resourcesBin = path.join(resourcesDir, 'bin', 'chatbot-daemon');
    const workspaceDir = path.join(root, 'workspace');
    const workspaceBin = path.join(workspaceDir, 'daemon', 'bin', 'chatbot-daemon');
    const pathDir = path.join(root, 'pathbin');
    const pathBin = path.join(pathDir, 'chatbot-daemon');

    makeExecutable(pathBin);
    expect(
      resolveDaemonBinaryPath({
        env: { PATH: pathDir },
        resourcesPath: resourcesDir,
        workspaceRoot: workspaceDir,
      })
    ).toBe(pathBin);

    makeExecutable(workspaceBin);
    expect(
      resolveDaemonBinaryPath({
        env: { PATH: pathDir },
        resourcesPath: resourcesDir,
        workspaceRoot: workspaceDir,
      })
    ).toBe(workspaceBin);

    makeExecutable(resourcesBin);
    expect(
      resolveDaemonBinaryPath({
        env: { PATH: pathDir },
        resourcesPath: resourcesDir,
        workspaceRoot: workspaceDir,
      })
    ).toBe(resourcesBin);

    makeExecutable(envBin);
    expect(
      resolveDaemonBinaryPath({
        env: { CHATBOT_DAEMON_BIN: envBin, PATH: pathDir },
        resourcesPath: resourcesDir,
        workspaceRoot: workspaceDir,
      })
    ).toBe(envBin);
  });

  it('resolves daemon config path with env overrides and migrates legacy config when needed', () => {
    const home = makeTempDir('chatbot-home-');
    const explicitCfg = path.join(home, 'custom', 'my.json');
    expect(
      resolveDaemonConfigPath({ CHATBOT_DAEMON_CONFIG: explicitCfg }, home)
    ).toBe(explicitCfg);

    const explicitHome = path.join(home, 'alt-home');
    expect(
      resolveDaemonConfigPath({ CHATBOT_DAEMON_HOME: explicitHome }, home)
    ).toBe(path.join(explicitHome, 'config.json'));

    const canonicalPath = path.join(home, '.chatbot-daemon', 'config.json');
    expect(resolveDaemonConfigPath({}, home)).toBe(canonicalPath);
    expect(existsSync(canonicalPath)).toBe(false);

    const legacyDir = path.join(home, '.pachat-daemon');
    mkdirSync(legacyDir, { recursive: true });
    const legacyPayload = JSON.stringify({
      serverUrl: 'http://127.0.0.1:7900',
      token: 'pat_legacy_token',
    });
    writeFileSync(path.join(legacyDir, 'config.json'), legacyPayload, 'utf8');

    expect(resolveDaemonConfigPath({}, home)).toBe(canonicalPath);
    expect(existsSync(canonicalPath)).toBe(true);
    expect(readFileSync(canonicalPath, 'utf8')).toBe(legacyPayload);
  });

  it('reads config summary safely without leaking raw PAT token', () => {
    const dir = makeTempDir('chatbot-cfg-');
    const cfgPath = path.join(dir, 'config.json');

    expect(readDaemonConfigSummary(cfgPath)).toEqual({
      configured: false,
      serverUrl: null,
      workdir: null,
    });

    writeFileSync(
      cfgPath,
      JSON.stringify({
        serverUrl: 'http://127.0.0.1:7900',
        token: 'pat_super_secret_token_value',
        daemonId: 'd_123',
        workdir: '/tmp/work',
      }),
      'utf8'
    );

    const summary = readDaemonConfigSummary(cfgPath);
    expect(summary).toEqual({
      configured: true,
      serverUrl: 'http://127.0.0.1:7900',
      workdir: '/tmp/work',
    });
    expect(JSON.stringify(summary)).not.toContain('pat_super_secret_token_value');
  });

  it('strips ANSI sequences and redacts pat_ tokens, --token flags, bridge tokens, and Bearer headers', () => {
    const raw =
      '\u001b[32mINFO\u001b[0m connected with pat_abc123_XYZ --token secret_val_99 CHATBOT_SIDEBAR_BROWSER_TOKEN=bridge_hex_998877 Authorization: Bearer header_secret_42';
    const cleaned = stripAnsiAndRedactSecrets(raw);
    expect(cleaned).toBe(
      'INFO connected with pat_[REDACTED] --token [REDACTED] CHATBOT_SIDEBAR_BROWSER_TOKEN=[REDACTED] Authorization: Bearer [REDACTED]'
    );
    expect(cleaned).not.toContain('pat_abc123_XYZ');
    expect(cleaned).not.toContain('secret_val_99');
    expect(cleaned).not.toContain('bridge_hex_998877');
    expect(cleaned).not.toContain('header_secret_42');
    expect(
      stripAnsiAndRedactSecrets('authorization: bearer lower_case_tok')
    ).toBe('authorization: bearer [REDACTED]');
  });

  it('parses chatbot-daemon probe tabular output', () => {
    const sample = [
      'PLATFORM  VERSION  SKILLS            PATH',
      'codex     0.42.0   3 (p:2 u:1 pl:0)  /opt/homebrew/bin/codex',
      'claude    1.0.5    8 (p:5 u:2 pl:1)  /usr/local/bin/claude',
      '',
      'Detected 2 CLI(s), 11 skill entries scanned across provider/universal/plugin roots.',
    ].join('\n');

    expect(parseProbeOutput(sample)).toEqual(['claude', 'codex']);
    expect(
      parseProbeOutput('No supported local agent CLIs detected on PATH.\n')
    ).toEqual([]);
  });

  it('round-trips daemon owner metadata and tolerates missing or corrupt files', () => {
    const dir = makeTempDir('chatbot-owner-');
    const cfgPath = path.join(dir, 'nested', 'config.json');
    const metaPath = resolveDaemonOwnerMetaPath(cfgPath);

    expect(metaPath).toBe(path.join(dir, 'nested', 'desktop-owner.json'));
    expect(readDaemonOwnerUserId(cfgPath)).toBeNull();

    writeDaemonOwnerUserId(cfgPath, '  user-alice  ');
    expect(existsSync(metaPath)).toBe(true);
    expect(readDaemonOwnerUserId(cfgPath)).toBe('user-alice');

    const parsed = JSON.parse(readFileSync(metaPath, 'utf8')) as {
      ownerUserId?: unknown;
      updatedAt?: unknown;
    };
    expect(parsed.ownerUserId).toBe('user-alice');
    expect(typeof parsed.updatedAt).toBe('string');

    if (process.platform !== 'win32') {
      expect(statSync(metaPath).mode & 0o777).toBe(0o600);
    }

    writeFileSync(metaPath, '{not-valid-json', 'utf8');
    expect(readDaemonOwnerUserId(cfgPath)).toBeNull();

    writeFileSync(metaPath, JSON.stringify({ ownerUserId: '   ' }), 'utf8');
    expect(readDaemonOwnerUserId(cfgPath)).toBeNull();

    writeFileSync(metaPath, JSON.stringify({ ownerUserId: 12345 }), 'utf8');
    expect(readDaemonOwnerUserId(cfgPath)).toBeNull();

    writeFileSync(metaPath, 'null', 'utf8');
    expect(readDaemonOwnerUserId(cfgPath)).toBeNull();
  });

  it('resolves default daemon workdir to ~/ChatBotWorkspace', () => {
    expect(resolveDefaultDaemonWorkdir('/Users/alice')).toBe(
      path.join('/Users/alice', 'ChatBotWorkspace')
    );
  });

  it('validates safe daemon workdirs and blocks root, $HOME, symlinks to $HOME, and sensitive system dirs', () => {
    const tempRoot = makeTempDir('chatbot-workdir-val-');
    const fakeHome = path.join(tempRoot, 'home');
    mkdirSync(fakeHome, { recursive: true });
    const homeSymlink = path.join(tempRoot, 'home-link');
    symlinkSync(fakeHome, homeSymlink);

    // Reject empty and whitespace strings
    expect(validateSafeDaemonWorkdir('', fakeHome, process.platform).valid).toBe(
      false
    );
    expect(
      validateSafeDaemonWorkdir('   ', fakeHome, process.platform).valid
    ).toBe(false);

    // Reject filesystem roots (POSIX and Windows)
    expect(validateSafeDaemonWorkdir('/', fakeHome, 'darwin').valid).toBe(false);
    expect(validateSafeDaemonWorkdir('/', fakeHome, 'linux').valid).toBe(false);
    expect(
      validateSafeDaemonWorkdir('C:\\', 'C:\\Users\\alice', 'win32').valid
    ).toBe(false);
    expect(
      validateSafeDaemonWorkdir('C:/', 'C:\\Users\\alice', 'win32').valid
    ).toBe(false);

    // Reject $HOME itself, trailing slash, ~, and symlinks pointing to $HOME
    expect(
      validateSafeDaemonWorkdir(fakeHome, fakeHome, process.platform).valid
    ).toBe(false);
    expect(
      validateSafeDaemonWorkdir(`${fakeHome}${path.sep}`, fakeHome, process.platform)
        .valid
    ).toBe(false);
    expect(validateSafeDaemonWorkdir('~', fakeHome, process.platform).valid).toBe(
      false
    );
    expect(
      validateSafeDaemonWorkdir(homeSymlink, fakeHome, process.platform).valid
    ).toBe(false);

    // Reject sensitive system directories
    for (const sysDir of [
      '/etc',
      '/etc/nginx',
      '/private/etc',
      '/usr',
      '/usr/local',
      '/bin',
      '/sbin',
      '/System',
      '/System/Library',
      '/Library',
      '/root',
      '/proc',
      '/sys',
      '/dev',
    ]) {
      expect(validateSafeDaemonWorkdir(sysDir, fakeHome, 'darwin').valid).toBe(
        false
      );
    }
    expect(
      validateSafeDaemonWorkdir(
        'C:\\Windows\\System32',
        'C:\\Users\\alice',
        'win32'
      ).valid
    ).toBe(false);

    // Allow ~/ChatBotWorkspace, nested project dirs, /tmp, and /var/folders
    const defaultWorkspace = resolveDefaultDaemonWorkdir(fakeHome);
    const defaultResult = validateSafeDaemonWorkdir(
      defaultWorkspace,
      fakeHome,
      process.platform
    );
    expect(defaultResult.valid).toBe(true);
    expect(defaultResult.resolvedPath).toBe(path.resolve(defaultWorkspace));

    const tempWorkspace = path.join(tempRoot, 'my-project');
    expect(
      validateSafeDaemonWorkdir(tempWorkspace, fakeHome, process.platform).valid
    ).toBe(true);
    expect(
      validateSafeDaemonWorkdir('/tmp/chatbot-test-ws', '/Users/alice', 'darwin')
        .valid
    ).toBe(true);
    expect(
      validateSafeDaemonWorkdir(
        '/var/folders/ab/cd/T/chatbot-test-ws',
        '/Users/alice',
        'darwin'
      ).valid
    ).toBe(true);
  });
});

describe('DaemonManager lifecycle', () => {
  const tempDirs: string[] = [];
  const managers: DaemonManager[] = [];

  afterEach(async () => {
    while (managers.length > 0) {
      const manager = managers.pop();
      if (manager) {
        await manager.dispose();
      }
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  function createFakeDaemonScript(dir: string): string {
    const scriptPath = path.join(dir, 'fake-chatbot-daemon');
    const script = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const cmd = args[0];

if (cmd === 'probe') {
  console.log('PLATFORM  VERSION  SKILLS  PATH');
  console.log('claude    1.2.3    2       /usr/bin/claude');
  console.log('codex     0.9.0    1       /usr/bin/codex');
  console.log('');
  console.log('Detected 2 CLI(s), 3 skill entries scanned across provider/universal/plugin roots.');
  process.exit(0);
}

if (cmd === 'login') {
  const serverIdx = args.indexOf('--server');
  const tokenIdx = args.indexOf('--token');
  const serverUrl = serverIdx >= 0 ? args[serverIdx + 1] : '';
  const token = tokenIdx >= 0 ? args[tokenIdx + 1] : '';
  const home = process.env.CHATBOT_DAEMON_HOME;
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(
    path.join(home, 'config.json'),
    JSON.stringify({ serverUrl, token, daemonId: 'd_fake' })
  );
  console.log('Logged in with ' + token);
  process.exit(0);
}

if (cmd === 'start') {
  console.error('\\u001b[36mstarting daemon token=pat_leaked_in_stderr_123\\u001b[0m');
  const timer = setInterval(() => {}, 1000);
  process.on('SIGTERM', () => {
    clearInterval(timer);
    console.error('chatbot-daemon stopped cleanly');
    process.exit(0);
  });
}
`;
    writeFileSync(scriptPath, script, 'utf8');
    chmodSync(scriptPath, 0o755);
    return scriptPath;
  }

  it('transitions from not_configured to running via configureAndStart, redacts logs, and stops cleanly', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'chatbot-dm-'));
    tempDirs.push(dir);
    const binPath = createFakeDaemonScript(dir);
    const daemonHome = path.join(dir, 'home');
    const workdir = path.join(dir, 'workspace');

    const manager = new DaemonManager({
      env: {
        ...process.env,
        CHATBOT_DAEMON_BIN: binPath,
        CHATBOT_DAEMON_HOME: daemonHome,
      },
      homeDir: dir,
      defaultWorkdir: workdir,
      detectExternalPid: async () => null,
    });
    managers.push(manager);

    const initial = await manager.getStatus();
    expect(initial.state).toBe('not_configured');
    expect(initial.binaryFound).toBe(true);
    expect(initial.configured).toBe(false);

    const detected = await manager.probe();
    expect(detected).toEqual(['claude', 'codex']);

    const running = await manager.configureAndStart({
      serverUrl: 'http://127.0.0.1:7900',
      token: 'pat_real_secret_abc987',
      workdir,
    });
    expect(running.state).toBe('running');
    expect(running.configured).toBe(true);
    expect(running.serverUrl).toBe('http://127.0.0.1:7900');
    expect(running.pid).toBeTypeOf('number');

    // Wait briefly for stderr log capture
    await new Promise((resolve) => setTimeout(resolve, 60));
    const snapshot = manager.getSnapshot();
    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain('pat_real_secret_abc987');
    expect(serialized).not.toContain('pat_leaked_in_stderr_123');
    expect(snapshot.recentLogs.some((line) => line.includes('pat_[REDACTED]'))).toBe(
      true
    );

    const stopped = await manager.stop();
    expect(stopped.state).toBe('stopped');
    expect(stopped.pid).toBeNull();
  });

  it('reports external state instead of spawning duplicate daemon when external process exists', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'chatbot-ext-'));
    tempDirs.push(dir);
    const binPath = createFakeDaemonScript(dir);
    const daemonHome = path.join(dir, 'home');
    const workdir = path.join(dir, 'workspace');
    mkdirSync(daemonHome, { recursive: true });
    writeFileSync(
      path.join(daemonHome, 'config.json'),
      JSON.stringify({
        serverUrl: 'http://127.0.0.1:7900',
        token: 'pat_external_token',
      }),
      'utf8'
    );

    const manager = new DaemonManager({
      env: {
        ...process.env,
        CHATBOT_DAEMON_BIN: binPath,
        CHATBOT_DAEMON_HOME: daemonHome,
      },
      homeDir: dir,
      defaultWorkdir: workdir,
      detectExternalPid: async () => 999_999,
    });
    managers.push(manager);

    const status = await manager.autoStartIfConfigured();
    expect(status.state).toBe('external');
    expect(status.pid).toBe(999_999);

    // dispose() must not throw or attempt to kill external daemon
    await expect(manager.dispose()).resolves.toBeUndefined();
  });

  it('persists ownerUserId via configureAndStart, stops managed daemon on logout, and ignores external daemons on logout', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'chatbot-acct-logout-'));
    tempDirs.push(dir);
    const binPath = createFakeDaemonScript(dir);
    const daemonHome = path.join(dir, 'home');
    const workdir = path.join(dir, 'workspace');

    const manager = new DaemonManager({
      env: {
        ...process.env,
        CHATBOT_DAEMON_BIN: binPath,
        CHATBOT_DAEMON_HOME: daemonHome,
      },
      homeDir: dir,
      defaultWorkdir: workdir,
      detectExternalPid: async () => null,
    });
    managers.push(manager);

    const running = await manager.configureAndStart({
      serverUrl: 'http://127.0.0.1:7900',
      token: 'pat_user_a_token',
      workdir,
      ownerUserId: 'user-a',
    });
    expect(running.state).toBe('running');
    expect(running.ownerUserId).toBe('user-a');
    expect(running.pid).toBeTypeOf('number');
    expect(readDaemonOwnerUserId(running.configPath)).toBe('user-a');

    const loggedOut = await manager.syncAccount(null);
    expect(loggedOut.state).toBe('stopped');
    expect(loggedOut.pid).toBeNull();
    expect(loggedOut.ownerUserId).toBe('user-a');
    expect(
      loggedOut.recentLogs.some((line) =>
        line.includes('stopped managed chatbot-daemon on logout')
      )
    ).toBe(true);

    // External terminal-started daemon must never be killed on logout
    const externalManager = new DaemonManager({
      env: {
        ...process.env,
        CHATBOT_DAEMON_BIN: binPath,
        CHATBOT_DAEMON_HOME: daemonHome,
      },
      homeDir: dir,
      defaultWorkdir: workdir,
      detectExternalPid: async () => 888_888,
    });
    managers.push(externalManager);

    const externalOnLogout = await externalManager.syncAccount(null);
    expect(externalOnLogout.state).toBe('external');
    expect(externalOnLogout.pid).toBe(888_888);
  });

  it('prepares on boot without auto-starting, auto-starts only for matching owner, and stops on account switch', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'chatbot-acct-switch-'));
    tempDirs.push(dir);
    const binPath = createFakeDaemonScript(dir);
    const daemonHome = path.join(dir, 'home');
    const workdir = path.join(dir, 'workspace');
    const configPath = path.join(daemonHome, 'config.json');

    mkdirSync(daemonHome, { recursive: true });
    writeFileSync(
      configPath,
      JSON.stringify({
        serverUrl: 'http://127.0.0.1:7900',
        token: 'pat_owner_a_token',
      }),
      'utf8'
    );
    writeDaemonOwnerUserId(configPath, 'user-a');

    const manager = new DaemonManager({
      env: {
        ...process.env,
        CHATBOT_DAEMON_BIN: binPath,
        CHATBOT_DAEMON_HOME: daemonHome,
      },
      homeDir: dir,
      defaultWorkdir: workdir,
      detectExternalPid: async () => null,
    });
    managers.push(manager);

    // Cold boot prepares status/probe WITHOUT auto-starting previous user's daemon
    const booted = await manager.prepareOnBoot();
    expect(booted.state).toBe('stopped');
    expect(booted.configured).toBe(true);
    expect(booted.ownerUserId).toBe('user-a');
    expect(booted.pid).toBeNull();

    // Matching account auto-starts the daemon
    const started = await manager.syncAccount('user-a');
    expect(started.state).toBe('running');
    expect(started.ownerUserId).toBe('user-a');
    expect(started.pid).toBeTypeOf('number');

    // Re-syncing the same account is idempotent and keeps the running child
    const resynced = await manager.syncAccount('user-a');
    expect(resynced.state).toBe('running');
    expect(resynced.pid).toBe(started.pid);

    // Switching to another account stops user-a's managed daemon and does NOT start user-a's config
    const switched = await manager.syncAccount('user-b');
    expect(switched.state).toBe('stopped');
    expect(switched.pid).toBeNull();
    expect(switched.ownerUserId).toBe('user-a');
    expect(
      switched.recentLogs.some((line) =>
        line.includes('stopped managed chatbot-daemon due to account switch')
      )
    ).toBe(true);
  });

  it('does not auto-start a legacy config with no owner metadata', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'chatbot-legacy-owner-'));
    tempDirs.push(dir);
    const binPath = createFakeDaemonScript(dir);
    const daemonHome = path.join(dir, 'home');
    const workdir = path.join(dir, 'workspace');
    const configPath = path.join(daemonHome, 'config.json');

    mkdirSync(daemonHome, { recursive: true });
    writeFileSync(
      configPath,
      JSON.stringify({
        serverUrl: 'http://127.0.0.1:7900',
        token: 'pat_legacy_unowned_token',
      }),
      'utf8'
    );

    const manager = new DaemonManager({
      env: {
        ...process.env,
        CHATBOT_DAEMON_BIN: binPath,
        CHATBOT_DAEMON_HOME: daemonHome,
      },
      homeDir: dir,
      defaultWorkdir: workdir,
      detectExternalPid: async () => null,
    });
    managers.push(manager);

    const synced = await manager.syncAccount('user-b');
    expect(synced.state).toBe('stopped');
    expect(synced.configured).toBe(true);
    expect(synced.ownerUserId).toBeNull();
    expect(synced.pid).toBeNull();
  });

  it('defaults to ~/ChatBotWorkspace, auto-creates it on start, and falls back when config.json has an unsafe workdir', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'chatbot-default-wd-'));
    tempDirs.push(dir);
    const binPath = createFakeDaemonScript(dir);
    const daemonHome = path.join(dir, 'daemon-home');
    const configPath = path.join(daemonHome, 'config.json');
    const expectedDefault = resolveDefaultDaemonWorkdir(dir);

    mkdirSync(daemonHome, { recursive: true });
    writeFileSync(
      configPath,
      JSON.stringify({
        serverUrl: 'http://127.0.0.1:7900',
        token: 'pat_safe_default_token',
        workdir: dir, // unsafe $HOME in existing config
      }),
      'utf8'
    );

    const manager = new DaemonManager({
      env: {
        ...process.env,
        CHATBOT_DAEMON_BIN: binPath,
        CHATBOT_DAEMON_HOME: daemonHome,
      },
      homeDir: dir,
      detectExternalPid: async () => null,
    });
    managers.push(manager);

    expect(manager.getSnapshot().workdir).toBe(expectedDefault);
    expect(existsSync(expectedDefault)).toBe(false);

    const started = await manager.start();
    expect(started.state).toBe('running');
    expect(started.workdir).toBe(expectedDefault);
    expect(existsSync(expectedDefault)).toBe(true);
  });

  it('validates workdir in start() and setWorkdir(), persists config.json atomically, and restarts running daemon', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'chatbot-set-wd-'));
    tempDirs.push(dir);
    const binPath = createFakeDaemonScript(dir);
    const daemonHome = path.join(dir, 'daemon-home');
    const configPath = path.join(daemonHome, 'config.json');
    const initialWorkdir = path.join(dir, 'initial-ws');
    const nextWorkdir = path.join(dir, 'next-ws');

    mkdirSync(daemonHome, { recursive: true });
    writeFileSync(
      configPath,
      JSON.stringify({
        serverUrl: 'http://127.0.0.1:7900',
        token: 'pat_workdir_secret',
        daemonId: 'd_keep_me',
      }),
      'utf8'
    );

    const manager = new DaemonManager({
      env: {
        ...process.env,
        CHATBOT_DAEMON_BIN: binPath,
        CHATBOT_DAEMON_HOME: daemonHome,
      },
      homeDir: dir,
      defaultWorkdir: initialWorkdir,
      detectExternalPid: async () => null,
    });
    managers.push(manager);

    // Rejects unsafe workdir in start() without spawning
    const failedStart = await manager.start({ workdir: dir });
    expect(failedStart.state).toBe('error');
    expect(failedStart.pid).toBeNull();
    expect(failedStart.lastError).toBeTruthy();

    // Rejects unsafe workdir in setWorkdir() without mutating state or config.json
    const rejected = await manager.setWorkdir('/');
    expect(rejected.ok).toBe(false);
    expect(rejected.error).toBeTruthy();
    expect(rejected.status.workdir).toBe(initialWorkdir);
    expect(readDaemonConfigSummary(configPath).workdir).toBeNull();

    // Start normally with safe workdir
    const started = await manager.start({ workdir: initialWorkdir });
    expect(started.state).toBe('running');
    expect(started.pid).toBeTypeOf('number');
    const firstPid = started.pid;

    // Update workdir while running: creates dir, persists config preserving keys & 0o600 perms, restarts daemon
    expect(existsSync(nextWorkdir)).toBe(false);
    const updated = await manager.setWorkdir(nextWorkdir);
    expect(updated.ok).toBe(true);
    expect(updated.error).toBeUndefined();
    expect(updated.status.state).toBe('running');
    expect(updated.status.workdir).toBe(nextWorkdir);
    expect(updated.status.pid).toBeTypeOf('number');
    expect(updated.status.pid).not.toBe(firstPid);
    expect(existsSync(nextWorkdir)).toBe(true);

    const persisted = JSON.parse(readFileSync(configPath, 'utf8')) as Record<
      string,
      unknown
    >;
    expect(persisted.workdir).toBe(nextWorkdir);
    expect(persisted.serverUrl).toBe('http://127.0.0.1:7900');
    expect(persisted.token).toBe('pat_workdir_secret');
    expect(persisted.daemonId).toBe('d_keep_me');
    if (process.platform !== 'win32') {
      expect(statSync(configPath).mode & 0o777).toBe(0o600);
    }
  });

  it('serializes concurrent start() calls without double-spawning chatbot-daemon', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'chatbot-serial-'));
    tempDirs.push(dir);
    const daemonHome = path.join(dir, 'home');
    const workdir = path.join(dir, 'workspace');
    const spawnLog = path.join(dir, 'spawns.log');
    const scriptPath = path.join(dir, 'counting-daemon');

    mkdirSync(daemonHome, { recursive: true });
    writeFileSync(
      path.join(daemonHome, 'config.json'),
      JSON.stringify({ serverUrl: 'http://127.0.0.1:7900', token: 'pat_serial_tok' }),
      'utf8'
    );
    writeFileSync(
      scriptPath,
      `#!/usr/bin/env node
const fs = require('node:fs');
if (process.argv[2] === 'start') {
  fs.appendFileSync(${JSON.stringify(spawnLog)}, process.pid + '\\n');
  const t = setInterval(() => {}, 1000);
  process.on('SIGTERM', () => { clearInterval(t); process.exit(0); });
}
`,
      'utf8'
    );
    chmodSync(scriptPath, 0o755);

    const manager = new DaemonManager({
      env: {
        ...process.env,
        CHATBOT_DAEMON_BIN: scriptPath,
        CHATBOT_DAEMON_HOME: daemonHome,
      },
      homeDir: dir,
      defaultWorkdir: workdir,
      detectExternalPid: async () => null,
    });
    managers.push(manager);

    const [s1, s2, s3] = await Promise.all([
      manager.start(),
      manager.start(),
      manager.start(),
    ]);

    expect(s1.state).toBe('running');
    expect(s2.state).toBe('running');
    expect(s3.state).toBe('running');
    expect(s1.pid).toBe(s2.pid);
    expect(s2.pid).toBe(s3.pid);

    const spawnedPids = readFileSync(spawnLog, 'utf8')
      .trim()
      .split(/\r?\n/)
      .filter(Boolean);
    expect(spawnedPids).toHaveLength(1);
    expect(readFileSync(resolveDaemonPidFilePath(path.join(daemonHome, 'config.json')), 'utf8').trim()).toBe(
      String(s1.pid)
    );
  });

  it('auto-restarts on unexpected crash with bounded backoff and settles in error once exhausted', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'chatbot-crash-'));
    tempDirs.push(dir);
    const daemonHome = path.join(dir, 'home');
    const workdir = path.join(dir, 'workspace');
    const attemptFile = path.join(dir, 'attempts.txt');
    const scriptPath = path.join(dir, 'flaky-daemon');

    mkdirSync(daemonHome, { recursive: true });
    writeFileSync(
      path.join(daemonHome, 'config.json'),
      JSON.stringify({ serverUrl: 'http://127.0.0.1:7900', token: 'pat_crash_tok' }),
      'utf8'
    );
    writeFileSync(
      scriptPath,
      `#!/usr/bin/env node
const fs = require('node:fs');
if (process.argv[2] === 'start') {
  fs.appendFileSync(${JSON.stringify(attemptFile)}, 'run\\n');
  setTimeout(() => {
    console.error('fatal crash boom');
    process.exit(1);
  }, 30);
}
`,
      'utf8'
    );
    chmodSync(scriptPath, 0o755);

    const manager = new DaemonManager({
      env: {
        ...process.env,
        CHATBOT_DAEMON_BIN: scriptPath,
        CHATBOT_DAEMON_HOME: daemonHome,
      },
      homeDir: dir,
      defaultWorkdir: workdir,
      detectExternalPid: async () => null,
      crashBackoff: {
        backoffDelaysMs: [25, 25],
        maxCrashesInWindow: 2,
        crashWindowMs: 60_000,
        healthyResetMs: 60_000,
      },
    });
    managers.push(manager);

    await manager.start();
    // Wait for initial run + 2 retries (3 total runs) to crash and exhaust budget.
    await new Promise((resolve) => setTimeout(resolve, 650));

    const runs = readFileSync(attemptFile, 'utf8')
      .trim()
      .split(/\r?\n/)
      .filter(Boolean);
    expect(runs.length).toBe(3);
    const snap = manager.getSnapshot();
    expect(snap.state).toBe('error');
    expect(snap.lastError).toContain('连续崩溃');
  });

  it('cancels pending crash-recovery timer cleanly on stop()', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'chatbot-cancel-retry-'));
    tempDirs.push(dir);
    const daemonHome = path.join(dir, 'home');
    const workdir = path.join(dir, 'workspace');
    const attemptFile = path.join(dir, 'attempts.txt');
    const scriptPath = path.join(dir, 'crash-once-daemon');

    mkdirSync(daemonHome, { recursive: true });
    writeFileSync(
      path.join(daemonHome, 'config.json'),
      JSON.stringify({ serverUrl: 'http://127.0.0.1:7900', token: 'pat_cancel_tok' }),
      'utf8'
    );
    writeFileSync(
      scriptPath,
      `#!/usr/bin/env node
const fs = require('node:fs');
if (process.argv[2] === 'start') {
  fs.appendFileSync(${JSON.stringify(attemptFile)}, 'run\\n');
  setTimeout(() => process.exit(1), 20);
}
`,
      'utf8'
    );
    chmodSync(scriptPath, 0o755);

    const manager = new DaemonManager({
      env: {
        ...process.env,
        CHATBOT_DAEMON_BIN: scriptPath,
        CHATBOT_DAEMON_HOME: daemonHome,
      },
      homeDir: dir,
      defaultWorkdir: workdir,
      detectExternalPid: async () => null,
      crashBackoff: {
        backoffDelaysMs: [200],
        maxCrashesInWindow: 3,
      },
    });
    managers.push(manager);

    await manager.start();
    await new Promise((resolve) => setTimeout(resolve, 100));
    await manager.stop();
    await new Promise((resolve) => setTimeout(resolve, 300));

    const runs = readFileSync(attemptFile, 'utf8')
      .trim()
      .split(/\r?\n/)
      .filter(Boolean);
    expect(runs).toHaveLength(1);
    expect(manager.getSnapshot().state).toBe('stopped');
  });

  it('buffers split stdout/stderr chunks before redacting secrets and throttles burst status emissions', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'chatbot-chunks-'));
    tempDirs.push(dir);
    const daemonHome = path.join(dir, 'home');
    const workdir = path.join(dir, 'workspace');
    const scriptPath = path.join(dir, 'chunked-log-daemon');

    mkdirSync(daemonHome, { recursive: true });
    writeFileSync(
      path.join(daemonHome, 'config.json'),
      JSON.stringify({ serverUrl: 'http://127.0.0.1:7900', token: 'pat_chunk_tok' }),
      'utf8'
    );
    writeFileSync(
      scriptPath,
      `#!/usr/bin/env node
if (process.argv[2] === 'start') {
  process.stdout.write('auth token=pat_split');
  setTimeout(() => {
    process.stdout.write('_secret_across_chunks_999\\n');
    for (let i = 0; i < 20; i++) {
      process.stderr.write('burst-line-' + i + '\\n');
    }
  }, 20);
  const t = setInterval(() => {}, 1000);
  process.on('SIGTERM', () => { clearInterval(t); process.exit(0); });
}
`,
      'utf8'
    );
    chmodSync(scriptPath, 0o755);

    const manager = new DaemonManager({
      env: {
        ...process.env,
        CHATBOT_DAEMON_BIN: scriptPath,
        CHATBOT_DAEMON_HOME: daemonHome,
      },
      homeDir: dir,
      defaultWorkdir: workdir,
      detectExternalPid: async () => null,
      logEmitThrottleMs: 120,
    });
    managers.push(manager);

    let emitCount = 0;
    manager.onStatusChange(() => {
      emitCount += 1;
    });

    await manager.start();
    const emitsAfterStart = emitCount;
    await new Promise((resolve) => setTimeout(resolve, 250));

    const snap = manager.getSnapshot();
    const joined = snap.recentLogs.join('\n');
    expect(joined).toContain('auth token=pat_[REDACTED]');
    expect(joined).not.toContain('pat_split');
    expect(joined).not.toContain('secret_across_chunks_999');
    expect(joined).toContain('burst-line-19');
    // 20+ lines emitted in a burst should coalesce into at most a couple of status events.
    expect(emitCount - emitsAfterStart).toBeLessThanOrEqual(3);
  });

  it('strips dev launcher env vars in buildDaemonEnv and detects external PID from PID file on win32', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'chatbot-win-pid-'));
    tempDirs.push(dir);
    const daemonHome = path.join(dir, 'home');
    const configPath = path.join(daemonHome, 'config.json');
    mkdirSync(daemonHome, { recursive: true });
    writeFileSync(
      configPath,
      JSON.stringify({ serverUrl: 'http://127.0.0.1:7900', token: 'pat_win_tok' }),
      'utf8'
    );

    const built = buildDaemonEnv(
      {
        NODE_ENV: 'development',
        NODE_PATH: '/some/dev/node_modules',
        ELECTRON_RUN_AS_NODE: '1',
        npm_lifecycle_event: 'desktop:dev',
        pnpm_config_hoist: 'true',
        PATH: '/usr/bin',
      },
      configPath,
      'darwin'
    );
    expect(built.NODE_ENV).toBeUndefined();
    expect(built.NODE_PATH).toBeUndefined();
    expect(built.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect(built.npm_lifecycle_event).toBeUndefined();
    expect(built.pnpm_config_hoist).toBeUndefined();
    expect(built.NO_PROXY).toContain('127.0.0.1');

    // Write a live external PID (use parent PID, guaranteed alive & != process.pid)
    const liveOtherPid = process.ppid > 0 && process.ppid !== process.pid ? process.ppid : 1;
    writeFileSync(resolveDaemonPidFilePath(configPath), `${liveOtherPid}\n`, 'utf8');

    const winManager = new DaemonManager({
      env: { CHATBOT_DAEMON_HOME: daemonHome },
      homeDir: dir,
      platform: 'win32',
    });
    managers.push(winManager);

    const status = await winManager.getStatus();
    expect(status.state).toBe('external');
    expect(status.pid).toBe(liveOtherPid);
  });
});
