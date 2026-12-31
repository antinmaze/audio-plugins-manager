import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { prepareReleaseAssets } from '../scripts/prepare-release-assets.mjs';

describe('downloadable macOS release assets', () => {
  let directory: string;
  beforeEach(async () => {
    directory = await fs.mkdtemp(
      path.join(os.tmpdir(), 'release-assets-test-'),
    );
    await fs.writeFile(
      path.join(directory, 'package.json'),
      JSON.stringify({ productName: 'AudioPlugins Manager', version: '0.1.1' }),
    );
    for (const arch of ['arm64', 'x64']) {
      const dmg = path.join(
        directory,
        'out',
        'make',
        'dmg',
        arch,
        `AudioPlugins Manager-0.1.1-${arch}.dmg`,
      );
      const zip = path.join(
        directory,
        'out',
        'make',
        'zip',
        'darwin',
        arch,
        `AudioPlugins Manager-darwin-${arch}-0.1.1.zip`,
      );
      await fs.mkdir(path.dirname(dmg), { recursive: true });
      await fs.mkdir(path.dirname(zip), { recursive: true });
      await fs.writeFile(dmg, 'abc');
      await fs.writeFile(zip, 'abc');
    }
  });
  afterEach(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });

  it('stages both architectures with unambiguous filenames and independently known checksums', async () => {
    const output = await prepareReleaseAssets(directory);
    const names = [
      'AudioPlugins-Manager-0.1.1-macOS-arm64.dmg',
      'AudioPlugins-Manager-0.1.1-macOS-arm64.zip',
      'AudioPlugins-Manager-0.1.1-macOS-x64.dmg',
      'AudioPlugins-Manager-0.1.1-macOS-x64.zip',
    ];
    expect(output.files.map((file: string) => path.basename(file))).toEqual(
      names,
    );
    expect(await fs.readFile(output.checksums, 'utf8')).toBe(
      names
        .map(
          (name) =>
            `ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  ${name}\n`,
        )
        .join(''),
    );
    for (const file of output.files)
      expect(await fs.readFile(file, 'utf8')).toBe('abc');
  });

  it('can stage one architecture without requiring the other build', async () => {
    await fs.rm(path.join(directory, 'out', 'make', 'dmg', 'x64'), {
      recursive: true,
    });
    const output = await prepareReleaseAssets(directory, ['arm64']);
    expect(output.files).toHaveLength(2);
    expect(
      output.files.every((file: string) => file.includes('macOS-arm64')),
    ).toBe(true);
  });

  it('refuses incomplete builds rather than publishing a partial release', async () => {
    await fs.rm(path.join(directory, 'out', 'make', 'dmg', 'x64'), {
      recursive: true,
    });
    await expect(prepareReleaseAssets(directory)).rejects.toThrow();
    await expect(
      fs.stat(path.join(directory, 'out', 'release')),
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('does not accept arbitrary architecture paths', async () => {
    await expect(
      prepareReleaseAssets(directory, ['../outside']),
    ).rejects.toThrow(/architecture/i);
  });
});
