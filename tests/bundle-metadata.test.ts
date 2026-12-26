import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readBundleMetadata } from '../src/main/inventory/bundle-metadata';

describe('macOS bundle metadata', () => {
  let directory: string;
  let bundle: string;
  let plist: string;
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
    <plist version="1.0"><dict>
      <key>CFBundleName</key><string>Room &amp; Echo</string>
      <key>CFBundleShortVersionString</key><string>2.0</string>
      <key>CFBundleIdentifier</key><string>test.room</string>
      <key>CFBundleIconFile</key><string>Room &amp; Echo.icns</string>
    </dict></plist>`;

  beforeEach(async () => {
    directory = await fs.mkdtemp(
      path.join(os.tmpdir(), 'bundle-metadata-test-'),
    );
    bundle = path.join(directory, 'Room.component');
    await fs.mkdir(path.join(bundle, 'Contents'), { recursive: true });
    plist = path.join(bundle, 'Contents', 'Info.plist');
  });
  afterEach(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });

  it.runIf(process.platform === 'darwin')(
    'reads XML entities and declared icon names',
    async () => {
      await fs.writeFile(plist, xml);
      expect(await readBundleMetadata(bundle)).toMatchObject({
        name: 'Room & Echo',
        version: '2.0',
        bundleIdentifier: 'test.room',
        iconFile: 'Room & Echo.icns',
      });
    },
  );

  it.runIf(process.platform === 'darwin')(
    'reads binary property lists as well as XML',
    async () => {
      await fs.writeFile(plist, xml);
      await promisify(execFile)('/usr/bin/plutil', [
        '-convert',
        'binary1',
        '--',
        plist,
      ]);
      expect((await fs.readFile(plist)).subarray(0, 8).toString()).toBe(
        'bplist00',
      );
      expect(await readBundleMetadata(bundle)).toMatchObject({
        name: 'Room & Echo',
        iconFile: 'Room & Echo.icns',
      });
    },
  );

  it('uses honest fallbacks for missing, invalid, oversized and linked metadata', async () => {
    expect(await readBundleMetadata(bundle)).toMatchObject({
      name: 'Room',
      iconFile: null,
    });
    await fs.writeFile(plist, 'not a plist');
    expect(await readBundleMetadata(bundle)).toMatchObject({
      name: 'Room',
      iconFile: null,
    });
    await fs.truncate(plist, 1024 * 1024 + 1);
    expect(await readBundleMetadata(bundle)).toMatchObject({
      name: 'Room',
      iconFile: null,
    });
    const outside = path.join(directory, 'Outside.plist');
    await fs.writeFile(outside, xml);
    await fs.rm(plist);
    await fs.symlink(outside, plist);
    expect(await readBundleMetadata(bundle)).toMatchObject({
      name: 'Room',
      iconFile: null,
    });
  });
});
