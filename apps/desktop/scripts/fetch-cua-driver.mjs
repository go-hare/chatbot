#!/usr/bin/env node

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CUA_DRIVER_VERSION =
  process.env.CHATBOT_CUA_DRIVER_VERSION?.trim() || '0.73.7';

const RELEASE_BASE_URL =
  process.env.CHATBOT_CUA_DRIVER_BASE_URL?.trim().replace(/\/+$/, '') ||
  `https://github.com/trycua/cua/releases/download/cua-driver-rs-v${CUA_DRIVER_VERSION}`;

// Pinned SHA-256 digests from trycua/cua cua-driver-rs-v0.73.7 SHA256SUMS.
const PINNED_ARCHIVES = {
  '0.73.7': {
    'darwin-arm64': {
      archive: 'cua-driver-rs-0.73.7-darwin-universal-binary.tar.gz',
      sha256: '5a20e20d1decb87a411edbc9bacc5da3496761abd09033a50fba56fe5876c9b9',
      files: ['cua-driver'],
      thinArch: 'arm64',
    },
    'darwin-x64': {
      archive: 'cua-driver-rs-0.73.7-darwin-universal-binary.tar.gz',
      sha256: '5a20e20d1decb87a411edbc9bacc5da3496761abd09033a50fba56fe5876c9b9',
      files: ['cua-driver'],
      thinArch: 'x86_64',
    },
    'win32-x64': {
      archive: 'cua-driver-rs-0.73.7-windows-x86_64-binary.zip',
      sha256: '6c631eabe1504c613d16567a2df245c441a7f37f11ca7818416e5085f9b2d8c3',
      files: ['cua-driver.exe', 'cua-driver-uia.exe'],
    },
    'win32-arm64': {
      archive: 'cua-driver-rs-0.73.7-windows-arm64-binary.zip',
      sha256: '61699be20963de8b535d60717da7c5205e416656da2d4e112dd13ccf46590190',
      files: ['cua-driver.exe', 'cua-driver-uia.exe'],
    },
    'linux-x64': {
      archive: 'cua-driver-rs-0.73.7-linux-x86_64-binary.tar.gz',
      sha256: 'dd1fe766084961b7b13117b87321d7fc501ace870eb2d50330ef94921ba1081e',
      files: ['cua-driver'],
    },
    'linux-arm64': {
      archive: 'cua-driver-rs-0.73.7-linux-arm64-binary.tar.gz',
      sha256: '78fb9aa5808d9957a5d2fa1f6d65bd490ca1a724806760a71d38c51afd26d680',
      files: ['cua-driver'],
    },
  },
};

function computeFileSha256(filePath) {
  return new Promise((resolvePromise, rejectPromise) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', rejectPromise);
    stream.on('end', () => resolvePromise(hash.digest('hex')));
  });
}

function downloadFile(url, destPath) {
  const tempPath = `${destPath}.tmp.${process.pid}`;
  rmSync(tempPath, { force: true });
  try {
    console.log(`[cua-driver] Downloading ${url}`);
    execFileSync(
      'curl',
      ['-fSL', '--retry', '3', '--retry-delay', '2', '-o', tempPath, url],
      { stdio: 'inherit' }
    );
    copyFileSync(tempPath, destPath);
  } finally {
    rmSync(tempPath, { force: true });
  }
}

function extractArchive(archivePath, targetDir) {
  mkdirSync(targetDir, { recursive: true });
  if (archivePath.endsWith('.tar.gz')) {
    execFileSync('tar', ['-xzf', archivePath, '-C', targetDir], {
      stdio: 'inherit',
    });
    return;
  }
  if (archivePath.endsWith('.zip')) {
    if (process.platform === 'win32') {
      execFileSync(
        'powershell',
        [
          '-NoProfile',
          '-Command',
          `Expand-Archive -LiteralPath '${archivePath.replace(/'/g, "''")}' -DestinationPath '${targetDir.replace(/'/g, "''")}' -Force`,
        ],
        { stdio: 'inherit' }
      );
      return;
    }
    const hasUnzip =
      spawnSync('unzip', ['-v'], { stdio: 'ignore' }).status === 0;
    if (hasUnzip) {
      execFileSync('unzip', ['-q', '-o', archivePath, '-d', targetDir], {
        stdio: 'inherit',
      });
      return;
    }
    execFileSync(
      'python3',
      [
        '-c',
        'import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])',
        archivePath,
        targetDir,
      ],
      { stdio: 'inherit' }
    );
    return;
  }
  throw new Error(`Unsupported cua-driver archive format: ${archivePath}`);
}

export async function ensureBundledCuaDriver({
  platform = process.platform,
  arch = process.arch,
  repoRoot,
  outDir,
}) {
  const normalizedArch = arch === 'arm64' ? 'arm64' : 'x64';
  const targetKey = `${platform}-${normalizedArch}`;
  const versionMap = PINNED_ARCHIVES[CUA_DRIVER_VERSION];
  const spec = versionMap?.[targetKey];
  if (!spec) {
    throw new Error(
      `No pinned cua-driver archive for version=${CUA_DRIVER_VERSION} target=${targetKey}`
    );
  }

  const cacheRoot =
    process.env.CHATBOT_CUA_DRIVER_CACHE_DIR?.trim() ||
    path.join(repoRoot, '.cache', 'cua-driver', `v${CUA_DRIVER_VERSION}`);
  mkdirSync(cacheRoot, { recursive: true });

  const archivePath = path.join(cacheRoot, spec.archive);
  let needDownload = true;
  if (existsSync(archivePath) && statSync(archivePath).size > 0) {
    const existingHash = await computeFileSha256(archivePath);
    if (existingHash === spec.sha256) {
      needDownload = false;
    } else {
      console.warn(
        `[cua-driver] Cached archive checksum mismatch (${existingHash}), re-downloading`
      );
      rmSync(archivePath, { force: true });
    }
  }

  if (needDownload) {
    downloadFile(`${RELEASE_BASE_URL}/${spec.archive}`, archivePath);
    const downloadedHash = await computeFileSha256(archivePath);
    if (downloadedHash !== spec.sha256) {
      rmSync(archivePath, { force: true });
      throw new Error(
        `cua-driver SHA-256 verification failed for ${spec.archive}: got ${downloadedHash}, want ${spec.sha256}`
      );
    }
  }

  const extractDir = mkdtempSync(path.join(tmpdir(), 'chatbot-cua-extract-'));
  try {
    extractArchive(archivePath, extractDir);
    mkdirSync(outDir, { recursive: true });
    const installed = [];

    for (const filename of spec.files) {
      const srcPath = path.join(extractDir, filename);
      if (!existsSync(srcPath)) {
        throw new Error(
          `Expected ${filename} inside ${spec.archive}, not found`
        );
      }
      const destPath = path.join(outDir, filename);
      rmSync(destPath, { force: true });

      if (
        platform === 'darwin' &&
        process.platform === 'darwin' &&
        spec.thinArch &&
        filename === 'cua-driver'
      ) {
        const lipoResult = spawnSync(
          'lipo',
          ['-thin', spec.thinArch, srcPath, '-output', destPath],
          { stdio: 'pipe' }
        );
        if (lipoResult.status !== 0) {
          copyFileSync(srcPath, destPath);
        }
      } else {
        copyFileSync(srcPath, destPath);
      }

      if (platform !== 'win32') {
        chmodSync(destPath, 0o755);
      }
      installed.push(destPath);
    }

    return {
      version: CUA_DRIVER_VERSION,
      files: installed,
      primaryBinPath: installed[0],
    };
  } finally {
    rmSync(extractDir, { recursive: true, force: true });
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const args = process.argv.slice(2);
  let platform = process.platform;
  let arch = process.arch;
  let outDir = '';
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--platform' && args[i + 1]) {
      platform = args[++i];
    } else if (args[i] === '--arch' && args[i + 1]) {
      arch = args[++i];
    } else if (args[i] === '--out' && args[i + 1]) {
      outDir = args[++i];
    }
  }
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(scriptDir, '..', '..', '..');
  const resolvedOut =
    outDir || path.join(repoRoot, '.cache', 'cua-driver', 'bin');
  ensureBundledCuaDriver({
    platform,
    arch,
    repoRoot,
    outDir: resolvedOut,
  })
    .then((res) => {
      console.log(
        `[cua-driver] Ready v${res.version}: ${res.files.join(', ')}`
      );
    })
    .catch((err) => {
      console.error('[cua-driver] Failed:', err);
      process.exit(1);
    });
}
