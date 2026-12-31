import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export async function prepareReleaseAssets(
  projectDirectory,
  architectures = ['arm64', 'x64'],
) {
  if (
    !architectures.length ||
    architectures.some((arch) => !['arm64', 'x64'].includes(arch))
  )
    throw new Error('Choose a supported macOS architecture: arm64 or x64.');
  const { productName, version } = JSON.parse(
    await fs.readFile(path.join(projectDirectory, 'package.json'), 'utf8'),
  );
  const output = path.join(projectDirectory, 'out', 'release', version);
  const candidates = [...new Set(architectures)].flatMap((arch) => [
    {
      source: path.join(
        projectDirectory,
        'out',
        'make',
        'dmg',
        arch,
        `${productName}-${version}-${arch}.dmg`,
      ),
      name: `AudioPlugins-Manager-${version}-macOS-${arch}.dmg`,
    },
    {
      source: path.join(
        projectDirectory,
        'out',
        'make',
        'zip',
        'darwin',
        arch,
        `${productName}-darwin-${arch}-${version}.zip`,
      ),
      name: `AudioPlugins-Manager-${version}-macOS-${arch}.zip`,
    },
  ]);
  // Validate every build before exposing any staged release files.
  for (const candidate of candidates) {
    const stat = await fs.lstat(candidate.source);
    if (!stat.isFile() || stat.size === 0)
      throw new Error(`Missing release asset: ${candidate.source}`);
  }
  await fs.mkdir(output, { recursive: true });
  const files = [];
  const sums = [];
  for (const { source, name } of candidates) {
    const destination = path.join(output, name);
    await fs.copyFile(source, destination);
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(destination)) hash.update(chunk);
    sums.push(`${hash.digest('hex')}  ${name}\n`);
    files.push(destination);
  }
  const checksums = path.join(output, 'SHA256SUMS.txt');
  await fs.writeFile(checksums, sums.join(''));
  return { files, checksums };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  const requested = process.argv.slice(2);
  const result = await prepareReleaseAssets(
    process.cwd(),
    requested.length ? requested : undefined,
  );
  console.log(
    `Prepared ${result.files.length} downloads and checksums in ${path.dirname(result.checksums)}`,
  );
}
