import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DaemonManager,
  parseProbeOutput,
  readDaemonConfigSummary,
  resolveDaemonBinaryPath,
  resolveDaemonConfigPath,
  stripAnsiAndRedactSecrets,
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

    const manager = new DaemonManager({
      env: {
        ...process.env,
        CHATBOT_DAEMON_BIN: binPath,
        CHATBOT_DAEMON_HOME: daemonHome,
      },
      homeDir: dir,
      defaultWorkdir: dir,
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
      workdir: dir,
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
      defaultWorkdir: dir,
      detectExternalPid: async () => 999_999,
    });
    managers.push(manager);

    const status = await manager.autoStartIfConfigured();
    expect(status.state).toBe('external');
    expect(status.pid).toBe(999_999);

    // dispose() must not throw or attempt to kill external daemon
    await expect(manager.dispose()).resolves.toBeUndefined();
  });
});
