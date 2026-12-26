// Explicit local-only maintenance import. Nothing is written to plugin folders.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const run = promisify(execFile);
const require = createRequire(import.meta.url);
const sourceBundle = '/Library/Audio/Plug-Ins/Components/BUSTERse.component';
const sourceRelative = 'Contents/Resources/OVER@2x.png';
const sourceFile = path.join(sourceBundle, sourceRelative);
const temporary = await fs.mkdtemp(
  path.join(os.tmpdir(), 'local-publisher-icon-'),
);

async function readRegular(file, maxBytes) {
  const stat = await fs.lstat(file);
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.size <= 0 ||
    stat.size > maxBytes ||
    (await fs.realpath(file)) !== file
  )
    throw new Error(
      'Source must be a bounded regular file without symbolic links',
    );
  return fs.readFile(file);
}

try {
  const metadata = await readRegular(
    path.join(sourceBundle, 'Contents/Info.plist'),
    1024 * 1024,
  );
  const plist = await new Promise((resolve, reject) => {
    const process = execFile(
      '/usr/bin/plutil',
      ['-convert', 'json', '-o', '-', '--', '-'],
      { timeout: 2000, maxBuffer: 2 * 1024 * 1024 },
      (error, stdout) => {
        try {
          if (error) reject(error);
          else resolve(JSON.parse(stdout));
        } catch (parseError) {
          reject(parseError);
        }
      },
    );
    process.stdin?.on('error', () => {});
    process.stdin?.end(metadata);
  });
  if (plist.CFBundleIdentifier !== 'com.AnalogObsession.audiounit.BUSTERse')
    throw new Error(
      'Publisher identity differs from the reviewed local bundle',
    );
  const png = await readRegular(sourceFile, 4 * 1024 * 1024);
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (
    png.length < 33 ||
    !png.subarray(0, 8).equals(signature) ||
    png.readUInt32BE(16) !== 354 ||
    png.readUInt32BE(20) !== 68
  )
    throw new Error(
      'Reviewed sprite dimensions changed; inspect it again before extracting',
    );
  const input = path.join(temporary, 'reviewed-sprite.png');
  const output = path.join(temporary, 'analog-obsession.png');
  await fs.writeFile(input, png);
  // The reviewed PNG is two stacked states of the same publisher wordmark.
  // Take only the lower red state; never use the compressor UI as a brand logo.
  await run(
    require('electron'),
    [path.join(root, 'scripts/crop-local-vendor-icon.cjs'), input, output],
    { timeout: 15000, maxBuffer: 16000 },
  );
  const normalized = await fs.readFile(output);
  if (
    !normalized.subarray(0, 8).equals(signature) ||
    normalized.length > 128 * 1024
  )
    throw new Error('Invalid normalized local artwork');
  await fs.writeFile(
    path.join(root, 'src/assets/vendors/analog-obsession.png'),
    normalized,
  );
  const manifestPath = path.join(root, 'src/assets/vendors/manifest.json');
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  manifest.icons['analog-obsession'] = {
    status: 'collected',
    file: 'analog-obsession.png',
    sourcePage: 'https://www.patreon.com/analogobsession',
    checkedAt: new Date().toISOString().slice(0, 10),
    kind: 'local-bundle-artwork',
    background: 'dark',
    localSource: {
      bundleName: path.basename(sourceBundle),
      bundleIdentifier: plist.CFBundleIdentifier,
      resource: sourceRelative,
      extraction:
        'Lower red publisher wordmark from a two-state 354×68 PNG sprite; crop x=0 y=34 width=354 height=34, resize longest edge to 128px',
    },
  };
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  console.log(
    JSON.stringify({
      publisher: 'Analog Obsession',
      source: 'reviewed local bundle resource',
      file: 'src/assets/vendors/analog-obsession.png',
      networkRequests: 0,
      pluginFilesChanged: 0,
    }),
  );
} finally {
  await fs.rm(temporary, { recursive: true, force: true });
}
