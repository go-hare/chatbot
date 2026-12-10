import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(scriptDir, '..');
const distDir = resolve(appRoot, 'dist');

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
  }),
  esbuild.build({
    ...sharedOptions,
    entryPoints: [resolve(appRoot, 'src/preload.ts')],
    outfile: resolve(distDir, 'preload.cjs'),
  }),
  esbuild.build({
    ...sharedOptions,
    entryPoints: [resolve(appRoot, 'src/webview-prompt-preload.ts')],
    outfile: resolve(distDir, 'webview-prompt-preload.cjs'),
  }),
]);
