import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { toLocalFileUrl } from '@chatbot/shared-util-desktop';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_BINARY_FILE_BYTES,
  MAX_TEXT_FILE_BYTES,
  readSafeLocalFile,
} from './local-file-reader';

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const raw = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const canonical = fs.realpathSync(raw);
  tempDirs.push(canonical);
  return canonical;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('readSafeLocalFile', () => {
  it('reads .svg files with both UTF-8 textContent and base64 dataUrl', async () => {
    const dir = createTempDir('chatbot-local-svg-');
    const svgPath = path.join(dir, 'diagram.svg');
    const svgContent =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>';
    fs.writeFileSync(svgPath, svgContent, 'utf8');

    const result = await readSafeLocalFile(svgPath);

    expect(result).toEqual({
      ok: true,
      path: svgPath,
      name: 'diagram.svg',
      mimeType: 'image/svg+xml',
      size: Buffer.byteLength(svgContent, 'utf8'),
      textContent: svgContent,
      dataUrl: `data:image/svg+xml;base64,${Buffer.from(svgContent, 'utf8').toString('base64')}`,
    });
  });

  it('reads .png files as base64 dataUrl without textContent', async () => {
    const dir = createTempDir('chatbot-local-png-');
    const pngPath = path.join(dir, 'preview.png');
    const pngBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]);
    fs.writeFileSync(pngPath, pngBytes);

    const result = await readSafeLocalFile(pngPath);

    expect(result.ok).toBe(true);
    expect(result.path).toBe(pngPath);
    expect(result.name).toBe('preview.png');
    expect(result.mimeType).toBe('image/png');
    expect(result.size).toBe(pngBytes.length);
    expect(result.dataUrl).toBe(
      `data:image/png;base64,${pngBytes.toString('base64')}`
    );
    expect(result.textContent).toBeUndefined();
  });

  it('reads file:// URLs containing spaces and Chinese characters', async () => {
    const dir = createTempDir('chatbot-local-url-');
    const nestedDir = path.join(dir, '输出 目录');
    fs.mkdirSync(nestedDir);
    const mdPath = path.join(nestedDir, '架构 说明.md');
    const markdown = '# 本地预览\n\n支持中文与空格路径。';
    fs.writeFileSync(mdPath, markdown, 'utf8');

    const encodedUrl = toLocalFileUrl(mdPath);
    const encodedResult = await readSafeLocalFile(encodedUrl);
    expect(encodedResult).toEqual({
      ok: true,
      path: mdPath,
      name: '架构 说明.md',
      mimeType: 'text/markdown',
      size: Buffer.byteLength(markdown, 'utf8'),
      textContent: markdown,
    });

    const rawUrl = `file://${mdPath}`;
    const rawResult = await readSafeLocalFile(rawUrl);
    expect(rawResult.ok).toBe(true);
    expect(rawResult.textContent).toBe(markdown);
  });

  it('infers mime types for text, code, .env.example, and unknown extensions', async () => {
    const dir = createTempDir('chatbot-local-types-');
    const htmlPath = path.join(dir, 'report.html');
    const envExamplePath = path.join(dir, '.env.example');
    const unknownTextPath = path.join(dir, 'notes.customext');
    const unknownBinPath = path.join(dir, 'blob.custombin');

    fs.writeFileSync(htmlPath, '<h1>Hi</h1>', 'utf8');
    fs.writeFileSync(envExamplePath, 'API_URL=http://localhost:3000\n', 'utf8');
    fs.writeFileSync(unknownTextPath, 'plain text without nul', 'utf8');
    fs.writeFileSync(unknownBinPath, Buffer.from([0x01, 0x00, 0x02, 0xff]));

    const htmlRes = await readSafeLocalFile(htmlPath);
    expect(htmlRes.ok).toBe(true);
    expect(htmlRes.mimeType).toBe('text/html');
    expect(htmlRes.textContent).toBe('<h1>Hi</h1>');

    const envRes = await readSafeLocalFile(envExamplePath);
    expect(envRes.ok).toBe(true);
    expect(envRes.mimeType).toBe('text/plain');
    expect(envRes.textContent).toBe('API_URL=http://localhost:3000\n');

    const unknownTextRes = await readSafeLocalFile(unknownTextPath);
    expect(unknownTextRes.ok).toBe(true);
    expect(unknownTextRes.mimeType).toBe('text/plain');
    expect(unknownTextRes.textContent).toBe('plain text without nul');

    const unknownBinRes = await readSafeLocalFile(unknownBinPath);
    expect(unknownBinRes.ok).toBe(true);
    expect(unknownBinRes.mimeType).toBe('application/octet-stream');
    expect(unknownBinRes.textContent).toBeUndefined();
    expect(unknownBinRes.dataUrl).toBeUndefined();
  });

  it('rejects relative paths, empty strings, invalid URLs, directories, and missing files', async () => {
    const dir = createTempDir('chatbot-local-invalid-');

    for (const invalidInput of [
      '',
      '   ',
      './diagram.svg',
      '../secret.txt',
      'relative/path.png',
      'file://remote-host.example/etc/passwd',
      'http://example.com/image.png',
    ]) {
      const res = await readSafeLocalFile(invalidInput);
      expect(res.ok).toBe(false);
      expect(res.error).toBeTruthy();
    }

    const dirRes = await readSafeLocalFile(dir);
    expect(dirRes.ok).toBe(false);
    expect(dirRes.error).toBeTruthy();

    const missingRes = await readSafeLocalFile(path.join(dir, 'missing.svg'));
    expect(missingRes.ok).toBe(false);
    expect(missingRes.error).toBeTruthy();
  });

  it('blocks sensitive secret paths both directly and through symlinks', async () => {
    const dir = createTempDir('chatbot-local-secret-');
    const sshDir = path.join(dir, '.ssh');
    fs.mkdirSync(sshDir);
    const keyFile = path.join(sshDir, 'id_rsa');
    fs.writeFileSync(keyFile, 'PRIVATE KEY', 'utf8');

    const upperAwsDir = path.join(dir, '.AWS');
    fs.mkdirSync(upperAwsDir);
    const awsCreds = path.join(upperAwsDir, 'credentials');
    fs.writeFileSync(awsCreds, 'secret', 'utf8');

    const npmrcFile = path.join(dir, '.npmrc');
    fs.writeFileSync(npmrcFile, '//registry/:_authToken=secret', 'utf8');

    const keychainDir = path.join(dir, 'Keychains');
    fs.mkdirSync(keychainDir);
    const keychainFile = path.join(keychainDir, 'login.keychain-db');
    fs.writeFileSync(keychainFile, 'secret', 'utf8');

    const symlinkToKey = path.join(dir, 'harmless-preview.svg');
    fs.symlinkSync(keyFile, symlinkToKey);

    const envFile = path.join(dir, '.env');
    fs.writeFileSync(envFile, 'SECRET_KEY=123\n', 'utf8');

    const envLocalFile = path.join(dir, '.env.local');
    fs.writeFileSync(envLocalFile, 'TOKEN=abc\n', 'utf8');

    const daemonDir = path.join(dir, '.chatbot-daemon');
    fs.mkdirSync(daemonDir);
    const daemonConfig = path.join(daemonDir, 'config.json');
    fs.writeFileSync(daemonConfig, '{"token":"secret"}', 'utf8');

    const legacyDaemonDir = path.join(dir, '.pachat-daemon');
    fs.mkdirSync(legacyDaemonDir);
    const legacyDaemonConfig = path.join(legacyDaemonDir, 'config.json');
    fs.writeFileSync(legacyDaemonConfig, '{"token":"secret"}', 'utf8');

    const kubeDir = path.join(dir, '.kube');
    fs.mkdirSync(kubeDir);
    const kubeConfig = path.join(kubeDir, 'config');
    fs.writeFileSync(kubeConfig, 'apiVersion: v1', 'utf8');

    const dockerDir = path.join(dir, '.docker');
    fs.mkdirSync(dockerDir);
    const dockerConfig = path.join(dockerDir, 'config.json');
    fs.writeFileSync(dockerConfig, '{"auths":{}}', 'utf8');

    const gitDir = path.join(dir, '.git');
    fs.mkdirSync(gitDir);
    const gitConfig = path.join(gitDir, 'config');
    fs.writeFileSync(gitConfig, '[core]\n', 'utf8');

    const zshHistory = path.join(dir, '.zsh_history');
    fs.writeFileSync(zshHistory, ': 1700000000:0;export SECRET=1\n', 'utf8');

    const bashHistory = path.join(dir, '.bash_history');
    fs.writeFileSync(bashHistory, 'export TOKEN=1\n', 'utf8');

    const credentialsJson = path.join(dir, 'credentials.json');
    fs.writeFileSync(credentialsJson, '{"key":"secret"}', 'utf8');

    const secretsJson = path.join(dir, 'secrets.json');
    fs.writeFileSync(secretsJson, '{"key":"secret"}', 'utf8');

    const secretsYaml = path.join(dir, 'secrets.yaml');
    fs.writeFileSync(secretsYaml, 'api_key: secret\n', 'utf8');

    const symlinkToEnv = path.join(dir, 'linked-config.ts');
    fs.symlinkSync(envFile, symlinkToEnv);

    for (const blockedPath of [
      keyFile,
      awsCreds,
      npmrcFile,
      keychainFile,
      symlinkToKey,
      envFile,
      envLocalFile,
      daemonConfig,
      legacyDaemonConfig,
      kubeConfig,
      dockerConfig,
      gitConfig,
      zshHistory,
      bashHistory,
      credentialsJson,
      secretsJson,
      secretsYaml,
      symlinkToEnv,
      '/etc/passwd',
      '/private/etc/passwd',
      '/etc/shadow',
      '/etc/sudoers',
    ]) {
      const res = await readSafeLocalFile(blockedPath);
      expect(res.ok).toBe(false);
      expect(res.error).toBe('安全策略禁止读取该敏感路径');
    }

    // Safe template env files and ordinary source/media files still succeed
    const envExample = path.join(dir, '.env.example');
    const envSample = path.join(dir, '.env.sample');
    const envTemplate = path.join(dir, '.env.template');
    const tsFile = path.join(dir, 'index.ts');
    fs.writeFileSync(envExample, 'PORT=3000\n', 'utf8');
    fs.writeFileSync(envSample, 'PORT=3000\n', 'utf8');
    fs.writeFileSync(envTemplate, 'PORT=3000\n', 'utf8');
    fs.writeFileSync(tsFile, 'export const ok = true;\n', 'utf8');

    for (const allowedPath of [envExample, envSample, envTemplate, tsFile]) {
      const res = await readSafeLocalFile(allowedPath);
      expect(res.ok).toBe(true);
      expect(res.mimeType).toBe('text/plain');
    }
  });

  it('enforces size limits for text/svg (2 MiB) and binary media (10 MiB)', async () => {
    const dir = createTempDir('chatbot-local-size-');

    const oversizedSvgPath = path.join(dir, 'huge.svg');
    fs.writeFileSync(
      oversizedSvgPath,
      Buffer.alloc(MAX_TEXT_FILE_BYTES + 1, 0x61)
    );
    const svgRes = await readSafeLocalFile(oversizedSvgPath);
    expect(svgRes.ok).toBe(false);
    expect(svgRes.size).toBe(MAX_TEXT_FILE_BYTES + 1);
    expect(svgRes.error).toBeTruthy();

    const midPngPath = path.join(dir, 'medium.png');
    fs.writeFileSync(
      midPngPath,
      Buffer.alloc(MAX_TEXT_FILE_BYTES + 1024, 0x01)
    );
    const midPngRes = await readSafeLocalFile(midPngPath);
    expect(midPngRes.ok).toBe(true);
    expect(midPngRes.mimeType).toBe('image/png');
    expect(midPngRes.dataUrl?.startsWith('data:image/png;base64,')).toBe(true);

    const oversizedPdfPath = path.join(dir, 'huge.pdf');
    fs.writeFileSync(
      oversizedPdfPath,
      Buffer.alloc(MAX_BINARY_FILE_BYTES + 1, 0x25)
    );
    const pdfRes = await readSafeLocalFile(oversizedPdfPath);
    expect(pdfRes.ok).toBe(false);
    expect(pdfRes.size).toBe(MAX_BINARY_FILE_BYTES + 1);
    expect(pdfRes.error).toBeTruthy();
  });

  it('expands ~/ and file:///~/ paths while still blocking sensitive files under home', async () => {
    const fakeHome = createTempDir('chatbot-local-home-');
    vi.spyOn(os, 'homedir').mockReturnValue(fakeHome);

    const desktopDir = path.join(fakeHome, 'Desktop');
    fs.mkdirSync(desktopDir);
    const mdPath = path.join(desktopDir, 'crm.md');
    fs.writeFileSync(mdPath, '# CRM Design\n', 'utf8');

    const sshDir = path.join(fakeHome, '.ssh');
    fs.mkdirSync(sshDir);
    fs.writeFileSync(path.join(sshDir, 'id_rsa'), 'PRIVATE KEY', 'utf8');

    const tildeRes = await readSafeLocalFile('~/Desktop/crm.md');
    expect(tildeRes.ok).toBe(true);
    expect(tildeRes.path).toBe(mdPath);
    expect(tildeRes.textContent).toBe('# CRM Design\n');

    const fileUrlRes = await readSafeLocalFile(toLocalFileUrl('~/Desktop/crm.md'));
    expect(fileUrlRes.ok).toBe(true);
    expect(fileUrlRes.path).toBe(mdPath);
    expect(fileUrlRes.textContent).toBe('# CRM Design\n');

    const secretTildeRes = await readSafeLocalFile('~/.ssh/id_rsa');
    expect(secretTildeRes.ok).toBe(false);
    expect(secretTildeRes.error).toBe('安全策略禁止读取该敏感路径');

    const secretUrlRes = await readSafeLocalFile(toLocalFileUrl('~/.ssh/id_rsa'));
    expect(secretUrlRes.ok).toBe(false);
    expect(secretUrlRes.error).toBe('安全策略禁止读取该敏感路径');
  });
});
