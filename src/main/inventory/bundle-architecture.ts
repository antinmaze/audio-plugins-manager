import type { Architecture } from '../../shared/plugin';
import { readBundlePrefix } from './bundle-resources';

// Enough for 64 fat_arch_64 entries. Never read or decode the executable body.
const HEADER_BYTES = 4096;
const MAX_ARCHITECTURES = 64;

export async function readBundleArchitecture(
  bundlePath: string,
  executableName: string,
): Promise<Architecture> {
  const header = await readBundlePrefix(
    bundlePath,
    ['Contents', 'MacOS', executableName],
    HEADER_BYTES,
  );
  if (!header || header.length < 8) return 'Unknown';
  const magic = header.readUInt32BE(0);
  const little =
    magic === 0xcefaedfe ||
    magic === 0xcffaedfe ||
    magic === 0xbebafeca ||
    magic === 0xbfbafeca;
  const readWord = (offset: number): number =>
    little ? header.readUInt32LE(offset) : header.readUInt32BE(offset);
  const cpus: number[] = [];
  if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(magic)) {
    const wide = magic === 0xfeedfacf || magic === 0xcffaedfe;
    if (header.length < (wide ? 32 : 28)) return 'Unknown';
    cpus.push(readWord(4));
  } else if ([0xcafebabe, 0xcafebabf, 0xbebafeca, 0xbfbafeca].includes(magic)) {
    const count = readWord(4);
    const stride = magic === 0xcafebabf || magic === 0xbfbafeca ? 32 : 20;
    if (
      !count ||
      count > MAX_ARCHITECTURES ||
      8 + count * stride > header.length
    )
      return 'Unknown';
    for (let index = 0; index < count; index += 1)
      cpus.push(readWord(8 + index * stride));
  } else return 'Unknown';
  const arm = cpus.includes(0x0100000c);
  const intel = cpus.includes(7) || cpus.includes(0x01000007);
  if (cpus.some((cpu) => ![7, 0x01000007, 0x0100000c].includes(cpu)))
    return 'Unknown';
  if (arm && intel) return 'Universal';
  if (arm) return 'Apple Silicon';
  if (intel) return 'Intel';
  return 'Unknown';
}
