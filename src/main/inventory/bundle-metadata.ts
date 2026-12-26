import { execFile } from 'node:child_process';
import path from 'node:path';
import { readBundleResource } from './bundle-resources';

export interface BundleMetadata {
  name: string;
  version: string | null;
  vendor: string | null;
  bundleIdentifier: string | null;
  iconFile: string | null;
}

export async function readBundleMetadata(
  bundlePath: string,
): Promise<BundleMetadata> {
  const contents = await readBundleResource(
    bundlePath,
    ['Contents', 'Info.plist'],
    1024 * 1024,
  );
  let values: Record<string, unknown> = {};
  if (contents) {
    // macOS's metadata parser handles XML entities and binary plists alike.
    // Feed bounded bytes on stdin; no shell, plugin binary or arbitrary command.
    values = await new Promise((resolve) => {
      const child = execFile(
        '/usr/bin/plutil',
        ['-convert', 'json', '-o', '-', '--', '-'],
        { timeout: 2000, maxBuffer: 2 * 1024 * 1024 },
        (error, stdout) => {
          if (error) return resolve({});
          try {
            const parsed: unknown = JSON.parse(stdout);
            resolve(
              parsed && typeof parsed === 'object' && !Array.isArray(parsed)
                ? (parsed as Record<string, unknown>)
                : {},
            );
          } catch {
            resolve({});
          }
        },
      );
      child.stdin?.on('error', () => {
        /* An early parser exit is handled above. */
      });
      child.stdin?.end(contents);
    });
  }
  const stringValue = (key: string): string | null => {
    const value = values[key];
    return typeof value === 'string' && value.trim() ? value : null;
  };
  return {
    name:
      stringValue('CFBundleDisplayName') ??
      stringValue('CFBundleName') ??
      path.basename(bundlePath, path.extname(bundlePath)),
    version:
      stringValue('CFBundleShortVersionString') ??
      stringValue('CFBundleVersion'),
    vendor:
      stringValue('NSHumanReadableCopyright') ??
      stringValue('CFBundleGetInfoString'),
    bundleIdentifier: stringValue('CFBundleIdentifier'),
    iconFile: stringValue('CFBundleIconFile'),
  };
}
