import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(scriptDir, '..');
const distDir = resolve(appRoot, 'dist');
const assetsDir = resolve(appRoot, 'assets');
const desktopPkg = JSON.parse(
  readFileSync(resolve(appRoot, 'package.json'), 'utf8')
);
const appVersion =
  typeof desktopPkg.version === 'string' && desktopPkg.version.trim()
    ? desktopPkg.version.trim()
    : '0.0.1';
const defaultBackendOrigin =
  process.env.CHATBOT_DEFAULT_BACKEND_ORIGIN?.trim() || '';

mkdirSync(distDir, { recursive: true });

const sharedOptions = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  sourcemap: true,
  logLevel: 'info',
};

await Promise.all([
  esbuild.build({
    ...sharedOptions,
    entryPoints: [resolve(appRoot, 'src/main.ts')],
    outfile: resolve(distDir, 'main.cjs'),
    define: {
      __CHATBOT_APP_VERSION__: JSON.stringify(appVersion),
      __CHATBOT_DEFAULT_BACKEND_ORIGIN__: JSON.stringify(defaultBackendOrigin),
    },
  }),
  esbuild.build({
    ...sharedOptions,
    entryPoints: [resolve(appRoot, 'src/preload.ts')],
    outfile: resolve(distDir, 'preload.cjs'),
    define: {
      __CHATBOT_DEFAULT_BACKEND_ORIGIN__: JSON.stringify(defaultBackendOrigin),
    },
  }),
  esbuild.build({
    ...sharedOptions,
    entryPoints: [resolve(appRoot, 'src/webview-prompt-preload.ts')],
    outfile: resolve(distDir, 'webview-prompt-preload.cjs'),
  }),
]);

for (const assetName of ['icon.png', 'icon.svg']) {
  const srcPath = resolve(assetsDir, assetName);
  if (existsSync(srcPath)) {
    copyFileSync(srcPath, resolve(distDir, assetName));
  }
}
