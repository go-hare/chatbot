#!/usr/bin/env node

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_NAME = 'ChatBot';
const BUNDLE_IDENTIFIER = 'com.chatbot.desktop';
const URL_SCHEME = 'chatbot';
const BUNDLE_SIGN_VERSION = 'signed-v2';
const PLIST_BUDDY = '/usr/libexec/PlistBuddy';
const LSREGISTER =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

const ICONSET_ENTRIES = [
  ['icon_16x16.png', 16],
  ['icon_16x16@2x.png', 32],
  ['icon_32x32.png', 32],
  ['icon_32x32@2x.png', 64],
  ['icon_128x128.png', 128],
  ['icon_128x128@2x.png', 256],
  ['icon_256x256.png', 256],
  ['icon_256x256@2x.png', 512],
  ['icon_512x512.png', 512],
  ['icon_512x512@2x.png', 1024],
];

const require = createRequire(import.meta.url);
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(scriptDir, '..');
const distDir = path.resolve(desktopDir, 'dist');
const entryPath = path.resolve(distDir, 'main.cjs');
const iconPngPath = path.resolve(desktopDir, 'assets', 'icon.png');

const rawArgs = process.argv.slice(2);
const prepareOnly = rawArgs.includes('--prepare-only');
const forwardArgs = rawArgs.filter((arg) => arg !== '--prepare-only');

if (!existsSync(entryPath)) {
  console.error(
    `[launch-dev] Desktop entry not found: ${entryPath}. Run "nx build desktop" first.`
  );
  process.exit(1);
}

const electronBinary = require('electron');
if (typeof electronBinary !== 'string' || electronBinary.length === 0) {
  console.error('[launch-dev] Failed to resolve Electron binary path.');
  process.exit(1);
}

function setPlistString(plistPath, key, value) {
  const setResult = spawnSync(
    PLIST_BUDDY,
    ['-c', `Set :${key} ${value}`, plistPath],
    { stdio: 'ignore' }
  );
  if (setResult.status === 0) {
    return;
  }
  execFileSync(PLIST_BUDDY, ['-c', `Add :${key} string ${value}`, plistPath], {
    stdio: 'ignore',
  });
}

function setPlistUrlScheme(plistPath, urlName, scheme) {
  spawnSync(PLIST_BUDDY, ['-c', 'Delete :CFBundleURLTypes', plistPath], {
    stdio: 'ignore',
  });
  execFileSync(
    PLIST_BUDDY,
    [
      '-c',
      'Add :CFBundleURLTypes array',
      '-c',
      'Add :CFBundleURLTypes:0 dict',
      '-c',
      `Add :CFBundleURLTypes:0:CFBundleURLName string ${urlName}`,
      '-c',
      'Add :CFBundleURLTypes:0:CFBundleURLSchemes array',
      '-c',
      `Add :CFBundleURLTypes:0:CFBundleURLSchemes:0 string ${scheme}`,
      plistPath,
    ],
    { stdio: 'ignore' }
  );
}

function cloneAppBundle(sourceApp, targetApp) {
  rmSync(targetApp, { recursive: true, force: true });
  const cowCopy = spawnSync('cp', ['-Rc', sourceApp, targetApp], {
    stdio: 'ignore',
  });
  if (cowCopy.status === 0) {
    return;
  }
  rmSync(targetApp, { recursive: true, force: true });
  execFileSync('cp', ['-R', sourceApp, targetApp], { stdio: 'inherit' });
}

function buildIcnsIcon(sourcePng, outputIcns) {
  const tempRoot = mkdtempSync(path.join(tmpdir(), 'chatbot-iconset-'));
  const iconsetDir = path.join(tempRoot, 'electron.iconset');
  try {
    mkdirSync(iconsetDir, { recursive: true });
    for (const [filename, size] of ICONSET_ENTRIES) {
      execFileSync(
        'sips',
        [
          '-z',
          String(size),
          String(size),
          sourcePng,
          '--out',
          path.join(iconsetDir, filename),
        ],
        { stdio: 'ignore' }
      );
    }
    execFileSync('iconutil', ['-c', 'icns', iconsetDir, '-o', outputIcns], {
      stdio: 'ignore',
    });
  } catch {
    // Skip icon customization if sips/iconutil fails.
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

function prepareMacAppBundle(binaryPath) {
  const sourceApp = path.resolve(path.dirname(binaryPath), '..', '..');
  const targetApp = path.resolve(distDir, `${APP_NAME}.app`);
  const targetBinary = path.join(targetApp, 'Contents', 'MacOS', 'Electron');
  const stampPath = path.join(distDir, '.chatbot-app-stamp');
  const plistPath = path.join(targetApp, 'Contents', 'Info.plist');
  const icnsPath = path.join(targetApp, 'Contents', 'Resources', 'electron.icns');

  const iconMtime = existsSync(iconPngPath)
    ? String(statSync(iconPngPath).mtimeMs)
    : 'none';
  const expectedStamp = `${binaryPath}\n${iconMtime}\n${APP_NAME}\n${BUNDLE_IDENTIFIER}\n${URL_SCHEME}\n${BUNDLE_SIGN_VERSION}\n`;

  const currentStamp = existsSync(stampPath)
    ? readFileSync(stampPath, 'utf8')
    : '';

  if (currentStamp !== expectedStamp || !existsSync(targetBinary)) {
    mkdirSync(distDir, { recursive: true });
    cloneAppBundle(sourceApp, targetApp);
    rmSync(path.join(targetApp, '.chatbot-stamp'), { force: true });
    setPlistString(plistPath, 'CFBundleName', APP_NAME);
    setPlistString(plistPath, 'CFBundleDisplayName', APP_NAME);
    setPlistString(plistPath, 'CFBundleIdentifier', BUNDLE_IDENTIFIER);
    setPlistUrlScheme(plistPath, BUNDLE_IDENTIFIER, URL_SCHEME);
    if (existsSync(iconPngPath)) {
      buildIcnsIcon(iconPngPath, icnsPath);
    }
    let signed = false;
    try {
      execFileSync(
        'codesign',
        ['--force', '--sign', '-', '--identifier', BUNDLE_IDENTIFIER, targetApp],
        { stdio: 'ignore' }
      );
      signed = true;
    } catch (error) {
      console.warn(
        `[launch-dev] Failed to ad-hoc sign ${targetApp}; macOS notifications may be blocked:`,
        error instanceof Error ? error.message : error
      );
    }
    if (existsSync(LSREGISTER)) {
      spawnSync(LSREGISTER, ['-f', targetApp], { stdio: 'ignore' });
    }
    if (signed) {
      writeFileSync(stampPath, expectedStamp, 'utf8');
    } else {
      rmSync(stampPath, { force: true });
    }
  }

  return targetBinary;
}

const executablePath =
  process.platform === 'darwin'
    ? prepareMacAppBundle(electronBinary)
    : electronBinary;

if (prepareOnly) {
  process.exit(0);
}

const child = spawn(executablePath, [entryPath, ...forwardArgs], {
  stdio: 'inherit',
});

const forwardSignal = (signal) => {
  if (!child.killed) {
    child.kill(signal);
  }
};

process.on('SIGINT', () => forwardSignal('SIGINT'));
process.on('SIGTERM', () => forwardSignal('SIGTERM'));

child.on('error', (error) => {
  console.error('[launch-dev] Failed to launch Electron:', error);
  process.exit(1);
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.exit(1);
  }
  process.exit(code ?? 0);
});
