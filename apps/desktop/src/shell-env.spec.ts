import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  appendMissingPathDirs,
  buildCleanChildEnv,
  installStdioErrorGuard,
  recoverLoginShellPath,
} from './shell-env';

describe('shell-env', () => {
  it('appends missing PATH directories without prepending or duplicating existing entries', () => {
    const merged = appendMissingPathDirs(
      '/Users/alice/.nvm/versions/node/v22/bin:/usr/bin:/bin',
      ['/opt/homebrew/bin', '/usr/bin', '/usr/local/bin', '/Users/alice/.local/bin'],
      ':'
    );
    expect(merged).toBe(
      '/Users/alice/.nvm/versions/node/v22/bin:/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin:/Users/alice/.local/bin'
    );
  });

  it('recovers login-shell PATH on macOS/Linux, strips rc banner noise, and appends common missing dirs', () => {
    const execMock = vi.fn(() => {
      return 'Welcome to zsh!\n__CHATBOT_PATH_START__/Users/alice/.nvm/bin:/opt/homebrew/bin:/usr/bin__CHATBOT_PATH_END__\n';
    });

    const recovered = recoverLoginShellPath({
      platform: 'darwin',
      homeDir: '/Users/alice',
      env: {
        SHELL: '/bin/zsh',
        PATH: '/usr/bin:/bin:/custom/existing/bin',
      },
      execFileSyncFn: execMock,
    });

    expect(execMock).toHaveBeenCalledWith(
      '/bin/zsh',
      ['-ilc', expect.stringContaining('$PATH')],
      expect.objectContaining({
        encoding: 'utf8',
        timeout: 3_000,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
    );
    expect(recovered.split(':')).toEqual([
      '/Users/alice/.nvm/bin',
      '/opt/homebrew/bin',
      '/usr/bin',
      '/bin',
      '/custom/existing/bin',
      '/usr/local/bin',
      '/Users/alice/.local/bin',
      '/Users/alice/.npm-global/bin',
      '/Users/alice/.cargo/bin',
    ]);
  });

  it('falls back cleanly to existing PATH + common dirs when login-shell probe times out or throws', () => {
    const execMock = vi.fn(() => {
      throw new Error('ETIMEDOUT');
    });

    const recovered = recoverLoginShellPath({
      platform: 'linux',
      homeDir: '/home/bob',
      env: {
        SHELL: '/bin/bash',
        PATH: '/usr/bin:/bin',
      },
      execFileSyncFn: execMock,
    });

    expect(recovered.split(':')).toEqual([
      '/usr/bin',
      '/bin',
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/home/bob/.local/bin',
      '/home/bob/.npm-global/bin',
      '/home/bob/.cargo/bin',
    ]);
  });

  it('leaves PATH untouched on win32 without spawning a POSIX login shell', () => {
    const execMock = vi.fn();
    const recovered = recoverLoginShellPath({
      platform: 'win32',
      env: { PATH: 'C:\\Windows\\System32;C:\\Program Files\\nodejs' },
      execFileSyncFn: execMock,
    });

    expect(execMock).not.toHaveBeenCalled();
    expect(recovered).toBe('C:\\Windows\\System32;C:\\Program Files\\nodejs');
  });

  it('strips dev launcher vars while keeping uppercase user settings and overrides', () => {
    const cleaned = buildCleanChildEnv(
      {
        HOME: '/Users/alice',
        PATH: '/Users/alice/repo/apps/desktop/node_modules/.bin:/Users/alice/repo/node_modules/.bin:/tmp/node-gyp-bin:/usr/local/bin',
        PNPM_HOME: '/Users/alice/Library/pnpm',
        NODE_ENV: 'development',
        NODE_PATH: '/Users/alice/repo/node_modules',
        ELECTRON_RUN_AS_NODE: '1',
        PNPM_SCRIPT_SRC_DIR: '/Users/alice/repo/apps/desktop',
        npm_lifecycle_event: 'desktop:dev',
        npm_config_shamefully_hoist: 'true',
        pnpm_config_store_dir: '/tmp/store',
        TURBO_HASH: 'abc123',
        ELECTRON_RENDERER_URL: 'http://localhost:4200',
        CUSTOM_AGENT_KEY: 'keep-me',
      },
      { CHATBOT_CUA_DRIVER_SOCKET: '/tmp/cua.sock' },
      'darwin'
    );

    expect(cleaned.HOME).toBe('/Users/alice');
    expect(cleaned.PNPM_HOME).toBe('/Users/alice/Library/pnpm');
    expect(cleaned.CUSTOM_AGENT_KEY).toBe('keep-me');
    expect(cleaned.CHATBOT_CUA_DRIVER_SOCKET).toBe('/tmp/cua.sock');
    expect(cleaned.PATH).toBe('/usr/local/bin');

    expect(cleaned.NODE_ENV).toBeUndefined();
    expect(cleaned.NODE_PATH).toBeUndefined();
    expect(cleaned.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect(cleaned.PNPM_SCRIPT_SRC_DIR).toBeUndefined();
    expect(cleaned.npm_lifecycle_event).toBeUndefined();
    expect(cleaned.npm_config_shamefully_hoist).toBeUndefined();
    expect(cleaned.pnpm_config_store_dir).toBeUndefined();
    expect(cleaned.TURBO_HASH).toBeUndefined();
    expect(cleaned.ELECTRON_RENDERER_URL).toBeUndefined();
  });

  it('strips inherited CHATBOT_CUA_DRIVER_* and CUA_DRIVER_* vars while preserving explicit overrides', () => {
    const cleaned = buildCleanChildEnv(
      {
        HOME: '/Users/alice',
        CHATBOT_CUA_DRIVER_BIN: '/stale/cua-driver',
        CHATBOT_CUA_DRIVER_SOCKET: '/tmp/stale.sock',
        CHATBOT_CUA_DRIVER_STATE_FILE: '/tmp/stale-state.json',
        CUA_DRIVER_EMBEDDED: '1',
        cua_driver_socket: '/tmp/lower-stale.sock',
      },
      {
        CHATBOT_CUA_DRIVER_STATE_FILE: '/private/run/desktop-control-state.json',
      },
      'darwin'
    );

    expect(cleaned.HOME).toBe('/Users/alice');
    expect(cleaned.CHATBOT_CUA_DRIVER_BIN).toBeUndefined();
    expect(cleaned.CHATBOT_CUA_DRIVER_SOCKET).toBeUndefined();
    expect(cleaned.CUA_DRIVER_EMBEDDED).toBeUndefined();
    expect(cleaned.cua_driver_socket).toBeUndefined();
    expect(cleaned.CHATBOT_CUA_DRIVER_STATE_FILE).toBe(
      '/private/run/desktop-control-state.json'
    );
  });

  it('swallows EPIPE and EIO stream errors on stdout/stderr via installStdioErrorGuard', () => {
    const fakeStdout = new EventEmitter();
    const fakeStderr = new EventEmitter();

    installStdioErrorGuard([fakeStdout, fakeStderr]);

    const epipe = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
    const eio = Object.assign(new Error('write EIO'), { code: 'EIO' });

    expect(() => fakeStdout.emit('error', epipe)).not.toThrow();
    expect(() => fakeStderr.emit('error', eio)).not.toThrow();
  });
});
