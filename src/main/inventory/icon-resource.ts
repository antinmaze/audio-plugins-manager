import path from 'node:path';
import { readBundleResource } from './bundle-resources';

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const maxIconBytes = 4 * 1024 * 1024;

function pngSize(buffer: Buffer): number | null {
  if (buffer.length < 33 || !buffer.subarray(0, 8).equals(pngSignature))
    return null;
  if (
    buffer.readUInt32BE(8) !== 13 ||
    buffer.toString('ascii', 12, 16) !== 'IHDR'
  )
    return null;
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (!width || !height || width > 2048 || height > 2048) return null;
  return Math.max(width, height);
}

// Modern ICNS resources contain PNG representations. Unsupported legacy/JPEG2000
// representations are intentionally left to the format fallback.
export function extractIconPng(contents: Buffer): Buffer | null {
  if (contents.length > maxIconBytes) return null;
  if (pngSize(contents)) return contents;
  if (contents.length < 8 || contents.toString('ascii', 0, 4) !== 'icns')
    return null;
  if (contents.readUInt32BE(4) !== contents.length) return null;
  let offset = 8;
  let best: Buffer | null = null;
  let bestScore = Infinity;
  const pngTypes = new Set([
    'icp4',
    'icp5',
    'icp6',
    'ic07',
    'ic08',
    'ic09',
    'ic10',
    'ic11',
    'ic12',
    'ic13',
    'ic14',
  ]);
  while (offset < contents.length) {
    if (offset + 8 > contents.length) return null;
    const type = contents.toString('ascii', offset, offset + 4);
    const length = contents.readUInt32BE(offset + 4);
    if (length < 8 || offset + length > contents.length) return null;
    if (pngTypes.has(type)) {
      const png = contents.subarray(offset + 8, offset + length);
      const size = pngSize(png);
      const score = size
        ? Math.abs(size - 64) + (size < 64 ? 2048 : 0)
        : Infinity;
      if (score < bestScore) {
        best = png;
        bestScore = score;
      }
    }
    offset += length;
  }
  return best;
}

export async function readIconResource(
  bundlePath: string,
  iconFile: string | null,
): Promise<Buffer | null> {
  if (!iconFile || iconFile.length > 512 || path.isAbsolute(iconFile))
    return null;
  const parts = iconFile.split('/');
  if (
    parts.some(
      (part) => !part || part === '.' || part === '..' || /[\\\0:]/.test(part),
    )
  )
    return null;
  const extension = path.extname(iconFile).toLowerCase();
  if (extension && extension !== '.png' && extension !== '.icns') return null;
  const candidates = extension
    ? [parts]
    : [
        [...parts.slice(0, -1), `${parts.at(-1)}.icns`],
        [...parts.slice(0, -1), `${parts.at(-1)}.png`],
      ];
  for (const candidate of candidates) {
    const contents = await readBundleResource(
      bundlePath,
      ['Contents', 'Resources', ...candidate],
      maxIconBytes,
    );
    const png = contents && extractIconPng(contents);
    if (png) return png;
  }
  return null;
}
