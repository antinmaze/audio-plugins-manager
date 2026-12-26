import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  extractIconPng,
  readIconResource,
} from '../src/main/inventory/icon-resource';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

function icns(...frames: [string, Buffer][]): Buffer {
  const entries = frames.map(([type, data]) => {
    const header = Buffer.alloc(8);
    header.write(type);
    header.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([header, data]);
  });
  const header = Buffer.alloc(8);
  header.write('icns');
  header.writeUInt32BE(
    entries.reduce((size, entry) => size + entry.length, 8),
    4,
  );
  return Buffer.concat([header, ...entries]);
}

describe('icon image selection', () => {
  it('accepts a bounded PNG and PNG-backed ICNS without executing anything', () => {
    expect(extractIconPng(png)).toEqual(png);
    expect(extractIconPng(icns(['icp4', png]))).toEqual(png);
  });

  it('prefers a 64-pixel frame over a smaller or oversized representation', () => {
    const medium = Buffer.from(png);
    medium.writeUInt32BE(64, 16);
    medium.writeUInt32BE(64, 20);
    const large = Buffer.from(png);
    large.writeUInt32BE(512, 16);
    large.writeUInt32BE(512, 20);
    expect(
      extractIconPng(icns(['icp4', png], ['ic09', large], ['icp6', medium])),
    ).toEqual(medium);
  });

  it('rejects malformed, oversized and unsupported representations', () => {
    expect(
      extractIconPng(Buffer.from('<svg onload="alert(1)"></svg>')),
    ).toBeNull();
    expect(extractIconPng(icns(['is32', Buffer.alloc(20)]))).toBeNull();
    const invalidLength = icns(['icp4', png]);
    invalidLength.writeUInt32BE(0, 12);
    expect(extractIconPng(invalidLength)).toBeNull();
    expect(extractIconPng(icns(['icp4', png]).subarray(0, 20))).toBeNull();
    const excessiveDimensions = Buffer.from(png);
    excessiveDimensions.writeUInt32BE(100000, 16);
    expect(extractIconPng(excessiveDimensions)).toBeNull();
    expect(extractIconPng(Buffer.alloc(4 * 1024 * 1024 + 1))).toBeNull();
  });
});

describe('bundle icon resource boundaries', () => {
  let directory: string;
  let bundle: string;
  let resources: string;

  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-icon-test-'));
    bundle = path.join(directory, 'Example.component');
    resources = path.join(bundle, 'Contents', 'Resources');
    await fs.mkdir(resources, { recursive: true });
  });
  afterEach(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });

  it('reads declared icons, including extensionless ICNS and nested resources', async () => {
    await fs.writeFile(
      path.join(resources, 'Example.icns'),
      icns(['icp4', png]),
    );
    expect(await readIconResource(bundle, 'Example')).toEqual(png);
    await fs.mkdir(path.join(resources, 'Icons'));
    await fs.writeFile(path.join(resources, 'Icons', 'Logo.png'), png);
    expect(await readIconResource(bundle, 'Icons/Logo.png')).toEqual(png);
  });

  it('falls back for absent, invalid or undeclared artwork rather than guessing', async () => {
    await fs.writeFile(path.join(resources, 'Logo.png'), png);
    await fs.writeFile(path.join(resources, 'Broken.png'), 'invalid');
    expect(await readIconResource(bundle, null)).toBeNull();
    expect(await readIconResource(bundle, 'Missing')).toBeNull();
    expect(await readIconResource(bundle, 'Broken.png')).toBeNull();
    expect(await readIconResource(bundle, 'Logo.svg')).toBeNull();
  });

  it('rejects absolute paths, traversal, backslashes and symlinked resources', async () => {
    const outside = path.join(directory, 'Outside.png');
    await fs.writeFile(outside, png);
    for (const unsafe of [
      outside,
      '../Outside.png',
      'Icons/../../Outside.png',
      '..\\Outside.png',
      'file:///Outside.png',
      '\0.png',
    ]) {
      expect(await readIconResource(bundle, unsafe)).toBeNull();
    }
    await fs.symlink(outside, path.join(resources, 'Link.png'));
    expect(await readIconResource(bundle, 'Link.png')).toBeNull();
    await fs.mkdir(path.join(directory, 'External'));
    await fs.writeFile(path.join(directory, 'External', 'Logo.png'), png);
    await fs.symlink(
      path.join(directory, 'External'),
      path.join(resources, 'LinkedFolder'),
    );
    expect(await readIconResource(bundle, 'LinkedFolder/Logo.png')).toBeNull();
    await fs.rm(resources, { recursive: true });
    await fs.symlink(path.join(directory, 'External'), resources);
    expect(await readIconResource(bundle, 'Logo.png')).toBeNull();
  });

  it('rejects large files and directories', async () => {
    await fs.writeFile(path.join(resources, 'Huge.png'), png);
    await fs.truncate(path.join(resources, 'Huge.png'), 4 * 1024 * 1024 + 1);
    expect(await readIconResource(bundle, 'Huge.png')).toBeNull();
    await fs.mkdir(path.join(resources, 'Folder.png'));
    expect(await readIconResource(bundle, 'Folder.png')).toBeNull();
  });
});
