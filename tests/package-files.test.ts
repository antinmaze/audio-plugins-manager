import { describe, expect, it } from 'vitest';
import { ignorePackagedFile } from '../scripts/package-files.mjs';

describe('packaged application contents', () => {
  it.each([
    '',
    '/package.json',
    '/.vite',
    '/.vite/build',
    '/.vite/build/main.cjs',
    '/.vite/build/inventory-worker.cjs',
    '/.vite/renderer/main_window/index.html',
    '/.vite/renderer/main_window/assets/renderer.js',
  ])('includes the runtime entry %s', (file) => {
    expect(ignorePackagedFile(file)).toBe(false);
  });
  it.each([
    '/.vitest',
    '/.vitest/json/output.json',
    '/.vite/dev-runtime',
    '/.vite/dev-runtime/Electron.app/Contents/MacOS/Electron',
    '/.vite/build-notes/private.txt',
    '/.vite/renderer-debug/output.json',
    '/src/main.ts',
    '/tests/scanner.test.ts',
    '/node_modules',
    '/.env',
    '/docs/releases.md',
  ])('excludes development-only file %s', (file) => {
    expect(ignorePackagedFile(file)).toBe(true);
  });
});
