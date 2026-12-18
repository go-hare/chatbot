#!/usr/bin/env node

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  cpSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureBundledCuaDriver } from './fetch-cua-driver.mjs';

const APP_NAME = 'ChatBot';
const BUNDLE_IDENTIFIER = 'com.chatbot.desktop';
const URL_SCHEME = 'chatbot';
const DEFAULT_BACKEND_ORIGIN = 'https://bot.550max.com';
const DEFAULT_RELEASE_PAGE_URL = 'https://github.com/go-hare/chatbot/releases';
const PLIST_BUDDY = '/usr/libexec/PlistBuddy';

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

const DAEMON_TARGETS = [
  {
    id: 'darwin-arm64',
    goos: 'darwin',
    goarch: 'arm64',
    binName: 'chatbot-daemon',
    archiveExt: 'tar.gz',
  },
  {
    id: 'darwin-x64',
    goos: 'darwin',
    goarch: 'amd64',
    binName: 'chatbot-daemon',
    archiveExt: 'tar.gz',
  },
  {
    id: 'linux-amd64',
    goos: 'linux',
    goarch: 'amd64',
    binName: 'chatbot-daemon',
    archiveExt: 'tar.gz',
  },
  {
    id: 'linux-arm64',
    goos: 'linux',
    goarch: 'arm64',
    binName: 'chatbot-daemon',
    archiveExt: 'tar.gz',
  },
  {
    id: 'windows-amd64',
    goos: 'windows',
    goarch: 'amd64',
    binName: 'chatbot-daemon.exe',
    archiveExt: 'zip',
  },
];

const require = createRequire(import.meta.url);
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(scriptDir, '..');
const repoRoot = path.resolve(desktopDir, '..', '..');
const desktopDistDir = path.resolve(desktopDir, 'dist');
const desktopAssetsDir = path.resolve(desktopDir, 'assets');
const webDistDir = path.resolve(repoRoot, 'apps', 'web', 'dist');
const daemonDir = path.resolve(repoRoot, 'daemon');
const defaultManifestPath = path.resolve(
  repoRoot,
  'backend',
  'gateway',
  'resources',
  'release.json'
);

function stripTrailingSlashes(value) {
  return value.replace(/\/+$/, '');
}

function validateHttpOrigin(raw, envName) {
  const cleaned = stripTrailingSlashes(raw.trim());
  let parsed;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new Error(`${envName} must be a valid http(s) URL, got "${raw}"`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${envName} must use http or https protocol, got "${raw}"`);
  }
  return cleaned;
}

function readDesktopVersion() {
  const pkgPath = path.resolve(desktopDir, 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const version = typeof pkg.version === 'string' ? pkg.version.trim() : '';
  if (!version) {
    throw new Error(`Missing version in ${pkgPath}`);
  }
  return version;
}

function readReleaseNotes(appVersion) {
  const envNotes = process.env.CHATBOT_RELEASE_NOTES?.trim();
  if (envNotes) {
    return envNotes;
  }
  if (existsSync(defaultManifestPath)) {
    try {
      const existing = JSON.parse(readFileSync(defaultManifestPath, 'utf8'));
      if (
        existing &&
        typeof existing.notes === 'string' &&
        existing.notes.trim().length > 0 &&
        existing.version === appVersion
      ) {
        return existing.notes.trim();
      }
    } catch {
      // Fall back to generated notes if default manifest cannot be parsed.
    }
  }
  return `ChatBot v${appVersion}`;
}

function runCommand(cmd, args, options = {}) {
  console.log(`[package-release] $ ${cmd} ${args.join(' ')}`);
  execFileSync(cmd, args, {
    stdio: 'inherit',
    ...options,
  });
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
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

function createZipArchive(archivePath, sourceFilePath, entryName) {
  rmSync(archivePath, { force: true });
  const hasZip = spawnSync('zip', ['-v'], { stdio: 'ignore' }).status === 0;
  if (hasZip) {
    execFileSync('zip', ['-q', '-j', archivePath, sourceFilePath], {
      stdio: 'inherit',
    });
    return;
  }
  execFileSync(
    'python3',
    [
      '-c',
      [
        'import sys, zipfile',
        'archive, src, arcname = sys.argv[1], sys.argv[2], sys.argv[3]',
        'with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as zf:',
        '    zf.write(src, arcname)',
      ].join('\n'),
      archivePath,
      sourceFilePath,
      entryName,
    ],
    { stdio: 'inherit' }
  );
}

function computeFileSha256(filePath) {
  return new Promise((resolvePromise, rejectPromise) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', rejectPromise);
    stream.on('end', () => resolvePromise(hash.digest('hex')));
  });
}

function buildDaemonArtifacts(appVersion, outputDir, stagingRoot) {
  const artifacts = [];
  const binaryByTarget = new Map();

  for (const target of DAEMON_TARGETS) {
    const targetStageDir = path.join(stagingRoot, target.id);
    mkdirSync(targetStageDir, { recursive: true });
    const binPath = path.join(targetStageDir, target.binName);

    runCommand(
      'go',
      [
        'build',
        '-trimpath',
        '-ldflags=-s -w',
        '-o',
        binPath,
        './cmd/chatbot-daemon',
      ],
      {
        cwd: daemonDir,
        env: {
          ...process.env,
          CGO_ENABLED: '0',
          GOOS: target.goos,
          GOARCH: target.goarch,
        },
      }
    );

    if (target.goos !== 'windows') {
      chmodSync(binPath, 0o755);
    }

    const archiveFilename = `chatbot-daemon-v${appVersion}-${target.id}.${target.archiveExt}`;
    const archivePath = path.join(outputDir, archiveFilename);
    rmSync(archivePath, { force: true });

    if (target.archiveExt === 'tar.gz') {
      execFileSync(
        'tar',
        ['-czf', archivePath, '-C', targetStageDir, target.binName],
        {
          stdio: 'inherit',
          env: {
            ...process.env,
            COPYFILE_DISABLE: '1',
          },
        }
      );
    } else {
      createZipArchive(archivePath, binPath, target.binName);
    }

    artifacts.push(archiveFilename);
    binaryByTarget.set(target.id, binPath);
  }

  return { artifacts, binaryByTarget };
}

export async function bundleCuaDriverForTarget(
  targetPlatform = process.platform,
  targetArch = process.arch,
  outDir = path.join(repoRoot, '.cache', 'cua-driver', 'bin')
) {
  if (process.env.CHATBOT_SKIP_CUA_DRIVER === '1') {
    return null;
  }
  const normalizedArch = targetArch === 'arm64' ? 'arm64' : 'x64';
  const cuaResult = await ensureBundledCuaDriver({
    platform: targetPlatform,
    arch: normalizedArch,
    repoRoot,
    outDir,
  });
  console.log(
    `[package-release] Bundled cua-driver v${cuaResult.version} (${targetPlatform}-${normalizedArch}): ${cuaResult.files.join(', ')}`
  );
  return cuaResult;
}

async function buildMacAppAndDmg(
  appVersion,
  outputDir,
  targetPlatform,
  targetArch,
  hostDaemonBinPath
) {
  const electronBinary = require('electron');
  if (typeof electronBinary !== 'string' || electronBinary.length === 0) {
    throw new Error('Failed to resolve Electron binary path from node_modules');
  }
  const sourceApp = path.resolve(path.dirname(electronBinary), '..', '..');
  if (!sourceApp.endsWith('.app') || !existsSync(sourceApp)) {
    throw new Error(`Unexpected Electron.app bundle path: ${sourceApp}`);
  }

  const targetApp = path.join(outputDir, `${APP_NAME}.app`);
  const resourcesDir = path.join(targetApp, 'Contents', 'Resources');
  const appDir = path.join(resourcesDir, 'app');
  const webTargetDir = path.join(resourcesDir, 'web');
  const binTargetDir = path.join(resourcesDir, 'bin');
  const plistPath = path.join(targetApp, 'Contents', 'Info.plist');
  const icnsPath = path.join(resourcesDir, 'electron.icns');
  const iconPngPath = path.join(desktopAssetsDir, 'icon.png');

  console.log(`[package-release] Assembling ${targetApp}`);
  cloneAppBundle(sourceApp, targetApp);
  rmSync(path.join(resourcesDir, 'default_app.asar'), { force: true });
  rmSync(appDir, { recursive: true, force: true });
  mkdirSync(appDir, { recursive: true });

  for (const bundleFile of [
    'main.cjs',
    'preload.cjs',
    'webview-prompt-preload.cjs',
  ]) {
    const src = path.join(desktopDistDir, bundleFile);
    if (!existsSync(src)) {
      throw new Error(`Missing built desktop file: ${src}`);
    }
    copyFileSync(src, path.join(appDir, bundleFile));
  }

  for (const iconFile of ['icon.png', 'icon.svg']) {
    const distIcon = path.join(desktopDistDir, iconFile);
    const assetIcon = path.join(desktopAssetsDir, iconFile);
    const src = existsSync(distIcon) ? distIcon : assetIcon;
    if (existsSync(src)) {
      copyFileSync(src, path.join(appDir, iconFile));
    }
  }

  const appPackageJson = {
    name: 'chatbot-desktop',
    productName: APP_NAME,
    version: appVersion,
    main: 'main.cjs',
    type: 'commonjs',
  };
  writeFileSync(
    path.join(appDir, 'package.json'),
    `${JSON.stringify(appPackageJson, null, 2)}\n`,
    'utf8'
  );

  if (!existsSync(path.join(webDistDir, 'index.html'))) {
    throw new Error(`Missing built web dist at ${webDistDir}`);
  }
  rmSync(webTargetDir, { recursive: true, force: true });
  cpSync(webDistDir, webTargetDir, { recursive: true });

  if (!hostDaemonBinPath || !existsSync(hostDaemonBinPath)) {
    throw new Error(
      `Missing host daemon binary for ${targetPlatform}-${targetArch}: ${hostDaemonBinPath}`
    );
  }
  mkdirSync(binTargetDir, { recursive: true });
  const bundledDaemonPath = path.join(binTargetDir, 'chatbot-daemon');
  copyFileSync(hostDaemonBinPath, bundledDaemonPath);
  chmodSync(bundledDaemonPath, 0o755);

  await bundleCuaDriverForTarget(targetPlatform, targetArch, binTargetDir);

  setPlistString(plistPath, 'CFBundleName', APP_NAME);
  setPlistString(plistPath, 'CFBundleDisplayName', APP_NAME);
  setPlistString(plistPath, 'CFBundleIdentifier', BUNDLE_IDENTIFIER);
  setPlistString(plistPath, 'CFBundleShortVersionString', appVersion);
  setPlistString(plistPath, 'CFBundleVersion', appVersion);
  setPlistUrlScheme(plistPath, BUNDLE_IDENTIFIER, URL_SCHEME);

  if (existsSync(iconPngPath)) {
    buildIcnsIcon(iconPngPath, icnsPath);
  }

  spawnSync('xattr', ['-cr', targetApp], { stdio: 'ignore' });
  runCommand('codesign', [
    '--force',
    '--deep',
    '--sign',
    '-',
    '--identifier',
    BUNDLE_IDENTIFIER,
    targetApp,
  ]);

  const dmgFilename = `${APP_NAME}-${appVersion}-${targetPlatform}-${targetArch}.dmg`;
  const dmgPath = path.join(outputDir, dmgFilename);
  rmSync(dmgPath, { force: true });

  const dmgStageDir = mkdtempSync(path.join(tmpdir(), 'chatbot-dmg-stage-'));
  try {
    cloneAppBundle(targetApp, path.join(dmgStageDir, `${APP_NAME}.app`));
    symlinkSync('/Applications', path.join(dmgStageDir, 'Applications'));
    runCommand('hdiutil', [
      'create',
      '-volname',
      APP_NAME,
      '-srcfolder',
      dmgStageDir,
      '-ov',
      '-format',
      'UDZO',
      dmgPath,
    ]);
  } finally {
    rmSync(dmgStageDir, { recursive: true, force: true });
  }

  return dmgFilename;
}

async function main() {
  const backendOrigin = validateHttpOrigin(
    process.env.CHATBOT_BACKEND_ORIGIN || DEFAULT_BACKEND_ORIGIN,
    'CHATBOT_BACKEND_ORIGIN'
  );
  const releaseBaseUrl = validateHttpOrigin(
    process.env.CHATBOT_RELEASE_BASE_URL || `${backendOrigin}/releases`,
    'CHATBOT_RELEASE_BASE_URL'
  );
  const releasePageUrl = validateHttpOrigin(
    process.env.CHATBOT_RELEASE_PAGE_URL || DEFAULT_RELEASE_PAGE_URL,
    'CHATBOT_RELEASE_PAGE_URL'
  );
  const outputDir = path.resolve(
    process.env.CHATBOT_OUTPUT_DIR?.trim() || path.join(repoRoot, 'release')
  );
  const appVersion = readDesktopVersion();
  const releaseNotes = readReleaseNotes(appVersion);

  console.log(`[package-release] Version: ${appVersion}`);
  console.log(`[package-release] Backend origin: ${backendOrigin}`);
  console.log(`[package-release] Release base URL: ${releaseBaseUrl}`);
  console.log(`[package-release] Output dir: ${outputDir}`);

  mkdirSync(outputDir, { recursive: true });

  // Step 1: Build web bundle in HTTP API mode with production site origin.
  runCommand('pnpm', ['exec', 'nx', 'build', 'web', '--skip-nx-cache'], {
    cwd: repoRoot,
    env: {
      ...process.env,
      VITE_API_MODE: 'http',
      VITE_BASE_PATH: '/',
      VITE_CHATBOT_SITE_URL: backendOrigin,
    },
  });

  // Step 2: Build Electron main/preload bundles with baked default backend origin.
  runCommand(
    process.execPath,
    [path.join(desktopDir, 'scripts', 'build.mjs')],
    {
      cwd: repoRoot,
      env: {
        ...process.env,
        CHATBOT_DEFAULT_BACKEND_ORIGIN: backendOrigin,
      },
    }
  );

  // Step 3 & 4: Cross-compile daemon archives and package desktop artifacts.
  const stagingRoot = mkdtempSync(path.join(tmpdir(), 'chatbot-release-stage-'));
  let producedFilenames = [];
  let dmgFilename = null;
  const targetPlatform =
    process.env.CHATBOT_TARGET_PLATFORM?.trim() || process.platform;
  const targetArch =
    (process.env.CHATBOT_TARGET_ARCH?.trim() || process.arch) === 'arm64'
      ? 'arm64'
      : 'x64';

  try {
    const { artifacts, binaryByTarget } = buildDaemonArtifacts(
      appVersion,
      outputDir,
      stagingRoot
    );
    producedFilenames = [...artifacts];

    if (targetPlatform === 'darwin' && process.platform === 'darwin') {
      const hostDaemonBin = binaryByTarget.get(`darwin-${targetArch}`);
      dmgFilename = await buildMacAppAndDmg(
        appVersion,
        outputDir,
        targetPlatform,
        targetArch,
        hostDaemonBin
      );
      producedFilenames.push(dmgFilename);
    } else {
      const cuaOutDir =
        process.env.CHATBOT_CUA_DRIVER_OUT_DIR?.trim() ||
        path.join(outputDir, 'resources', 'bin');
      await bundleCuaDriverForTarget(targetPlatform, targetArch, cuaOutDir);
    }
  } finally {
    rmSync(stagingRoot, { recursive: true, force: true });
  }

  // Step 5: Compute exact SHA-256 and byte size for every produced artifact.
  producedFilenames.sort();
  const checksumLines = [];
  const artifactMetaByName = new Map();

  for (const filename of producedFilenames) {
    const filePath = path.join(outputDir, filename);
    const sha256 = await computeFileSha256(filePath);
    const size = statSync(filePath).size;
    artifactMetaByName.set(filename, { filename, sha256, size });
    checksumLines.push(`${sha256}  ${filename}`);
  }

  const sha256SumsPath = path.join(outputDir, 'SHA256SUMS.txt');
  writeFileSync(sha256SumsPath, `${checksumLines.join('\n')}\n`, 'utf8');

  const assets = {
    'darwin-arm64': { downloadUrl: '', sha256: '', size: 0 },
    'darwin-x64': { downloadUrl: '', sha256: '', size: 0 },
    'win32-x64': { downloadUrl: '', sha256: '', size: 0 },
    'linux-x64': { downloadUrl: '', sha256: '', size: 0 },
  };
  if (dmgFilename) {
    const dmgMeta = artifactMetaByName.get(dmgFilename);
    assets[`${targetPlatform}-${targetArch}`] = {
      downloadUrl: `${releaseBaseUrl}/${dmgFilename}`,
      sha256: dmgMeta.sha256,
      size: dmgMeta.size,
    };
  }

  const releaseManifest = {
    version: appVersion,
    publishedAt: new Date().toISOString(),
    notes: releaseNotes,
    mandatory: false,
    minSupportedVersion: '0.0.1',
    downloadUrl: '',
    releasePageUrl,
    sha256: '',
    size: 0,
    assets,
  };

  const releaseJsonPath = path.join(outputDir, 'release.json');
  writeFileSync(
    releaseJsonPath,
    `${JSON.stringify(releaseManifest, null, 2)}\n`,
    'utf8'
  );

  console.log('\n[package-release] Release artifacts:');
  for (const filename of producedFilenames) {
    const meta = artifactMetaByName.get(filename);
    console.log(`  - ${filename} (${meta.size} bytes) sha256=${meta.sha256}`);
  }
  console.log(`  - SHA256SUMS.txt`);
  console.log(`  - release.json`);
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  main().catch((error) => {
    console.error('[package-release] Failed:', error);
    process.exit(1);
  });
}
