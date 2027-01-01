import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const BUILD_VERSION = 'privileged-helper-1';
// Leave space for AppleScript, the JSON request and bootstrap within ARG_MAX.
const MAX_BASE64_BYTES = 180 * 1024;
const commonFlags = [
  '-Os',
  '-Wall',
  '-Wextra',
  '-Werror',
  '-fobjc-arc',
  '-mmacosx-version-min=13.0',
  '-Wl,-dead_strip',
  '-Wl,-x',
];

async function embedding(binaryPath) {
  const stat = await fs.lstat(binaryPath);
  if (
    !stat.isFile() ||
    stat.size < 1024 ||
    stat.size > (MAX_BASE64_BYTES * 3) / 4
  ) {
    throw new Error('Privileged helper has an invalid or oversized binary.');
  }
  const bytes = await fs.readFile(binaryPath);
  const magic = bytes.readUInt32BE(0);
  if (![0xcffaedfe, 0xfeedfacf, 0xcafebabe, 0xbebafeca].includes(magic)) {
    throw new Error('Privileged helper is not a Mach-O executable.');
  }
  const base64 = bytes.toString('base64');
  if (
    base64.length > MAX_BASE64_BYTES ||
    !bytes.equals(Buffer.from(base64, 'base64'))
  ) {
    throw new Error(
      'Privileged helper exceeds the safe bootstrap argument budget.',
    );
  }
  return { base64, path: binaryPath };
}

/**
 * Build-time only: embed the returned bytes into main's ASAR bundle. Never load
 * this user-writable cache path after authentication. No signing, elevation,
 * daemon installation, or runtime plugin access is performed here.
 * @param {{arch?: 'arm64' | 'x64' | 'universal', projectDirectory?: string}} [options]
 * @returns {Promise<{base64: string, path: string}>}
 */
export async function buildPrivilegedHelper({
  arch = process.arch,
  projectDirectory = repoRoot,
} = {}) {
  if (!['arm64', 'x64', 'universal'].includes(arch))
    throw new Error('Unsupported helper architecture.');
  if (process.platform !== 'darwin')
    throw new Error(
      'Build the privileged helper on macOS with clang and Foundation.',
    );
  const source = path.join(projectDirectory, 'native', 'plugin-operations.m');
  const [sourceBytes, packageBytes] = await Promise.all([
    fs.readFile(source),
    fs.readFile(path.join(projectDirectory, 'package.json'), 'utf8'),
  ]);
  const version = JSON.parse(packageBytes).version;
  const fingerprint = createHash('sha256')
    .update(sourceBytes)
    .update(
      JSON.stringify({
        arch,
        build: BUILD_VERSION,
        version,
        flags: commonFlags,
      }),
    )
    .digest('hex');
  const cache = path.join(
    projectDirectory,
    'out',
    'native-helper',
    fingerprint,
  );
  const binary = path.join(cache, 'plugin-operations');
  try {
    return await embedding(binary);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  console.info(`Building macOS privileged helper (${arch})…`);
  await fs.mkdir(cache, { recursive: true });
  const temporary = path.join(cache, `compiling-${randomUUID()}`);
  const architectures =
    arch === 'universal'
      ? ['arm64', 'x86_64']
      : [arch === 'x64' ? 'x86_64' : 'arm64'];
  try {
    await exec(
      '/usr/bin/clang',
      [
        ...commonFlags,
        ...architectures.flatMap((architecture) => ['-arch', architecture]),
        source,
        '-framework',
        'Foundation',
        '-o',
        temporary,
      ],
      { maxBuffer: 1024 * 1024 },
    );
    await embedding(temporary);
    await fs.chmod(temporary, 0o700);
    await fs.rename(temporary, binary);
    const result = await embedding(binary);
    console.info(
      `Privileged helper ready (${arch}; ${result.base64.length} base64 bytes).`,
    );
    return result;
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const args = process.argv.slice(2);
  const arch = args[0] === '--arch' ? args[1] : args[0];
  const expectedLength = args[0] === '--arch' ? 2 : arch ? 1 : 0;
  if (args.length !== expectedLength || (args[0] === '--arch' && !arch)) {
    console.error(
      'Usage: build-privileged-helper.mjs [--arch] [arm64|x64|universal]',
    );
    process.exitCode = 1;
  } else {
    buildPrivilegedHelper(arch ? { arch } : {})
      .then(({ path: binary }) => {
        console.info(`Build output: ${binary}`);
      })
      .catch((error) => {
        console.error(`Privileged helper build failed: ${error.message}`);
        process.exitCode = 1;
      });
  }
}
