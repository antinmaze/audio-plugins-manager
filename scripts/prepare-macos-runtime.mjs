import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const NATIVE_NAME = 'AudioPlugins';

// Forge's normal dev binary is Electron.app. AppKit reads its Info.plist, not
// app.setName() or the JavaScript Menu label. Never patch the installed runtime.
export async function prepareMacOSRuntime(projectDirectory) {
  const require = createRequire(path.join(projectDirectory, 'package.json'));
  const originalExecutable = require('electron');
  if (typeof originalExecutable !== 'string')
    throw new Error(
      'Prepare the development runtime from Node.js, not inside Electron.',
    );
  if (process.platform !== 'darwin') return originalExecutable;
  const sourceBundle = path.resolve(
    path.dirname(originalExecutable),
    '..',
    '..',
  );
  const sourcePlist = path.join(sourceBundle, 'Contents', 'Info.plist');
  const [plistBytes, binaryStat] = await Promise.all([
    fs.readFile(sourcePlist),
    fs.stat(originalExecutable),
  ]);
  const fingerprint = createHash('sha256')
    .update(plistBytes)
    .update(
      `${originalExecutable}:${binaryStat.size}:${binaryStat.mtimeMs}:${NATIVE_NAME}:v2`,
    )
    .digest('hex')
    .slice(0, 16);
  const cache = path.join(projectDirectory, '.vite', 'dev-runtime');
  const destination = path.join(cache, fingerprint);
  const executable = path.join(
    destination,
    'Electron.app',
    'Contents',
    'MacOS',
    'Electron',
  );
  const marker = path.join(destination, '.ready');
  try {
    if ((await fs.readFile(marker, 'utf8')) === fingerprint) {
      await fs.access(executable);
      return executable;
    }
  } catch {
    // A new Electron version or incomplete build needs its own prepared copy.
  }

  console.info('Preparing AudioPlugins macOS development runtime…');
  await fs.mkdir(cache, { recursive: true });
  const staging = await fs.mkdtemp(path.join(cache, 'preparing-'));
  try {
    const bundle = path.join(staging, 'Electron.app');
    await fs.cp(sourceBundle, bundle, {
      recursive: true,
      verbatimSymlinks: true,
    });
    const plist = path.join(bundle, 'Contents', 'Info.plist');
    const { stdout } = await exec('/usr/bin/plutil', [
      '-convert',
      'json',
      '-o',
      '-',
      '--',
      plist,
    ]);
    const values = JSON.parse(stdout);
    values.CFBundleName = NATIVE_NAME;
    values.CFBundleDisplayName = NATIVE_NAME;
    values.CFBundleIdentifier = 'com.example.audio-plugins-manager.development';
    await fs.writeFile(plist, JSON.stringify(values));
    await exec('/usr/bin/plutil', ['-convert', 'xml1', '--', plist]);
    // Modifying the bundle plist invalidates its signature; preserve JIT/runtime
    // entitlements and re-sign only this disposable, local development copy.
    await exec('/usr/bin/codesign', [
      '--force',
      '--deep',
      '--sign',
      '-',
      '--preserve-metadata=entitlements,flags',
      bundle,
    ]);
    await fs.writeFile(path.join(staging, '.ready'), fingerprint);
    try {
      await fs.rename(staging, destination);
    } catch (error) {
      // Two simultaneous starts can prepare the same immutable runtime.
      if (error.code !== 'EEXIST' && error.code !== 'ENOTEMPTY') throw error;
      if ((await fs.readFile(marker, 'utf8')) !== fingerprint) throw error;
    }
    console.info('AudioPlugins macOS development runtime ready.');
    return executable;
  } finally {
    await fs.rm(staging, { recursive: true, force: true });
  }
}
