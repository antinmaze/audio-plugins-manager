import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readBundleArchitecture } from '../src/main/inventory/bundle-architecture';

describe('bounded Mach-O architecture reads', () => {
  let directory: string;
  let bundle: string;
  let binary: string;
  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bundle-header-test-'));
    bundle = path.join(directory, 'Room.component');
    binary = path.join(bundle, 'Contents', 'MacOS', 'Room');
    await fs.mkdir(path.dirname(binary), { recursive: true });
  });
  afterEach(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });

  it.each([
    [true, true, 0x0100000c, 'Apple Silicon'],
    [true, true, 0x01000007, 'Intel'],
    [false, true, 0x01000007, 'Intel'],
    [true, false, 7, 'Intel'],
    [true, true, 18, 'Unknown'],
  ] as const)(
    'reads thin headers (littleEndian=%s, 64bit=%s, cpu=%s)',
    async (little, wide, cpu, expected) => {
      const header = Buffer.alloc(wide ? 32 : 28);
      if (little) {
        header.writeUInt32LE(wide ? 0xfeedfacf : 0xfeedface, 0);
        header.writeUInt32LE(cpu, 4);
      } else {
        header.writeUInt32BE(wide ? 0xfeedfacf : 0xfeedface, 0);
        header.writeUInt32BE(cpu, 4);
      }
      await fs.writeFile(binary, header);
      expect(await readBundleArchitecture(bundle, 'Room')).toBe(expected);
    },
  );

  it.each([
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ] as const)(
    'reads universal tables (littleEndian=%s, 64bit=%s)',
    async (little, wide) => {
      const stride = wide ? 32 : 20;
      const header = Buffer.alloc(8 + 2 * stride);
      const write = (value: number, offset: number) =>
        little
          ? header.writeUInt32LE(value, offset)
          : header.writeUInt32BE(value, offset);
      write(wide ? 0xcafebabf : 0xcafebabe, 0);
      write(2, 4);
      write(0x0100000c, 8);
      write(0x01000007, 8 + stride);
      await fs.writeFile(binary, header);
      expect(await readBundleArchitecture(bundle, 'Room')).toBe('Universal');
    },
  );

  it('rejects invalid and oversized tables without guessing from payload strings', async () => {
    for (const bytes of [
      Buffer.from('arm64 x86_64'),
      Buffer.from([0xcf, 0xfa, 0xed, 0xfe]),
    ]) {
      await fs.writeFile(binary, bytes);
      expect(await readBundleArchitecture(bundle, 'Room')).toBe('Unknown');
    }
    const header = Buffer.alloc(4096);
    header.writeUInt32BE(0xcafebabe, 0);
    for (const count of [0, 65, 0xffffffff]) {
      header.writeUInt32BE(count, 4);
      await fs.writeFile(binary, header);
      expect(await readBundleArchitecture(bundle, 'Room')).toBe('Unknown');
    }
    header.writeUInt32BE(2, 4);
    await fs.writeFile(binary, header.subarray(0, 28));
    expect(await readBundleArchitecture(bundle, 'Room')).toBe('Unknown');
  });

  it('does not follow executable links, parent links or metadata traversal', async () => {
    const outside = path.join(directory, 'Outside');
    const header = Buffer.alloc(32);
    header.writeUInt32LE(0xfeedfacf);
    header.writeUInt32LE(0x01000007, 4);
    await fs.writeFile(outside, header);
    await fs.symlink(outside, binary);
    expect(await readBundleArchitecture(bundle, 'Room')).toBe('Unknown');
    expect(await readBundleArchitecture(bundle, '../../../Outside')).toBe(
      'Unknown',
    );
    await fs.rm(path.dirname(binary), { recursive: true });
    const linked = path.join(directory, 'Linked');
    await fs.mkdir(linked);
    await fs.writeFile(path.join(linked, 'Room'), header);
    await fs.symlink(linked, path.dirname(binary));
    expect(await readBundleArchitecture(bundle, 'Room')).toBe('Unknown');
  });

  it('reads only the header of a multi-gigabyte sparse executable', async () => {
    const file = await fs.open(binary, 'w');
    try {
      const header = Buffer.alloc(32);
      header.writeUInt32LE(0xfeedfacf);
      header.writeUInt32LE(0x01000007, 4);
      await file.write(header);
      await file.truncate(3 * 1024 * 1024 * 1024);
    } finally {
      await file.close();
    }
    expect(await readBundleArchitecture(bundle, 'Room')).toBe('Intel');
  });
});
