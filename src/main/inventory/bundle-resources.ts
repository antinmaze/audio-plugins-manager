import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

// Only regular, bounded files inside a bundle; never follow resource symlinks.
export async function readBundleResource(
  bundlePath: string,
  components: string[],
  maxBytes: number,
): Promise<Buffer | null> {
  return readBundleBytes(bundlePath, components, maxBytes, false);
}

// Large executables are allowed, but only a fixed-size header is ever allocated.
export async function readBundlePrefix(
  bundlePath: string,
  components: string[],
  maxBytes: number,
): Promise<Buffer | null> {
  return readBundleBytes(bundlePath, components, maxBytes, true);
}

async function readBundleBytes(
  bundlePath: string,
  components: string[],
  maxBytes: number,
  prefixOnly: boolean,
): Promise<Buffer | null> {
  if (
    components.length === 0 ||
    components.some(
      (part) => !part || part === '.' || part === '..' || /[/\\\0]/.test(part),
    )
  )
    return null;

  let file: fs.FileHandle | undefined;
  try {
    let current = bundlePath;
    const parents = [bundlePath];
    for (const component of components.slice(0, -1)) {
      current = path.join(current, component);
      parents.push(current);
    }
    for (const parent of parents) {
      const stat = await fs.lstat(parent);
      if (!stat.isDirectory() || stat.isSymbolicLink()) return null;
    }
    file = await fs.open(
      path.join(bundlePath, ...components),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const stat = await file.stat();
    if (
      !stat.isFile() ||
      stat.size <= 0 ||
      (!prefixOnly && stat.size > maxBytes)
    )
      return null;
    const buffer = Buffer.alloc(
      prefixOnly
        ? Math.min(stat.size, maxBytes)
        : Math.min(stat.size + 1, maxBytes + 1),
    );
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(
        buffer,
        length,
        buffer.length - length,
        length,
      );
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > maxBytes) return null;
    return buffer.subarray(0, length);
  } catch {
    return null;
  } finally {
    await file?.close();
  }
}
