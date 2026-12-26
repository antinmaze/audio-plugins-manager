import { nativeImage } from 'electron';
import { readIconResource } from './icon-resource';

export async function readBundleIcon(
  bundlePath: string,
  iconFile: string | null,
): Promise<string | null> {
  try {
    const png = await readIconResource(bundlePath, iconFile);
    if (!png) return null;
    const image = nativeImage.createFromBuffer(png);
    if (image.isEmpty()) return null;
    const { width, height } = image.getSize();
    const thumbnail = image.resize(
      width >= height ? { width: 64 } : { height: 64 },
    );
    const dataUrl = thumbnail.toDataURL();
    return dataUrl.length <= 64 * 1024 ? dataUrl : null;
  } catch {
    // Missing, unsupported or malformed artwork must never stop an inventory.
    return null;
  }
}
