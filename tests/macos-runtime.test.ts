import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import { beforeAll, describe, expect, it } from 'vitest';
import { prepareMacOSRuntime } from '../scripts/prepare-macos-runtime.mjs';

const exec = promisify(execFile);
const require = createRequire(import.meta.url);

describe.runIf(process.platform === 'darwin')(
  'native macOS development identity',
  () => {
    let executable: string;
    let original: string;
    let originalPlist: Buffer;
    beforeAll(async () => {
      original = require('electron') as string;
      originalPlist = await fs.readFile(
        path.join(path.dirname(original), '..', 'Info.plist'),
      );
      executable = await prepareMacOSRuntime(process.cwd());
    }, 60000);

    it('creates a signed AudioPlugins bundle without changing the installed Electron', async () => {
      expect(executable).not.toBe(original);
      expect(
        executable.startsWith(path.join(process.cwd(), '.vite', 'dev-runtime')),
      ).toBe(true);
      const plist = path.join(path.dirname(executable), '..', 'Info.plist');
      for (const key of ['CFBundleName', 'CFBundleDisplayName']) {
        expect(
          (
            await exec('/usr/bin/plutil', [
              '-extract',
              key,
              'raw',
              '-o',
              '-',
              plist,
            ])
          ).stdout.trim(),
        ).toBe('AudioPlugins');
      }
      const bundle = path.resolve(path.dirname(executable), '..', '..');
      await exec('/usr/bin/codesign', [
        '--verify',
        '--deep',
        '--strict',
        bundle,
      ]);
      expect(
        await fs.readFile(
          path.join(path.dirname(original), '..', 'Info.plist'),
        ),
      ).toEqual(originalPlist);
    });

    it('reuses the prepared bundle rather than copying it on every launch', async () => {
      const before = await fs.stat(executable);
      expect(await prepareMacOSRuntime(process.cwd())).toBe(executable);
      const after = await fs.stat(executable);
      expect(after.ino).toBe(before.ino);
      expect(after.mtimeMs).toBe(before.mtimeMs);
    });
  },
);
