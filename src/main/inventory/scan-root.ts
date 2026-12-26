import fs from 'node:fs/promises';
import path from 'node:path';
import { readBundleMetadata } from './bundle-metadata';
import { readBundleArchitecture } from './bundle-architecture';
import type { ScanRoot } from './scanner';
import type { Architecture, PluginInstallation } from '../../shared/plugin';

export interface RootScanProgress {
  phase: 'metadata' | 'icon' | 'size';
  completedPlugins: number;
  currentPath: string;
}

export interface RootScanOptions {
  root: ScanRoot;
  pluginPaths: readonly string[];
  onProgress?: (progress: RootScanProgress) => void;
  readIcon?: (
    bundlePath: string,
    iconFile: string | null,
  ) => Promise<string | null>;
  signal?: AbortSignal;
}

export type RootScanner = (
  options: RootScanOptions,
) => Promise<PluginInstallation[]>;

async function getDirectorySize(directory: string, depth = 0): Promise<number> {
  if (depth > 6) return 0;
  try {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    let size = 0;
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory())
        size += await getDirectorySize(entryPath, depth + 1);
      else {
        try {
          const stat = await fs.stat(entryPath);
          size += stat.size;
        } catch {
          // Keep scanning when one metadata entry becomes unavailable.
        }
      }
    }
    return size;
  } catch {
    return 0;
  }
}

export function detectArchitecture(contents: string): Architecture {
  if (/arm64.*x86_64|x86_64.*arm64/i.test(contents)) return 'Universal';
  if (/arm64/i.test(contents)) return 'Apple Silicon';
  if (/x86_64|i386/i.test(contents)) return 'Intel';
  return 'Unknown';
}

// Node-only work: safe to run in a worker, without importing any Electron API.
export async function scanRootPlugins({
  root,
  pluginPaths,
  onProgress,
  readIcon,
  signal,
}: RootScanOptions): Promise<PluginInstallation[]> {
  const installations: PluginInstallation[] = [];
  const report = (
    phase: RootScanProgress['phase'],
    currentPath: string,
  ): void => {
    onProgress?.({
      phase,
      currentPath,
      completedPlugins: installations.length,
    });
  };
  for (const pluginPath of pluginPaths) {
    signal?.throwIfAborted();
    report('metadata', pluginPath);
    const metadata = await readBundleMetadata(pluginPath);
    let addedAt: string | null = null;
    try {
      const stat = await fs.lstat(pluginPath);
      if (Number.isFinite(stat.birthtimeMs) && stat.birthtimeMs > 0)
        addedAt = stat.birthtime.toISOString();
    } catch {
      /* Missing creation timestamps are never inferred from mtime. */
    }
    let iconDataUrl: string | null = null;
    if (readIcon && metadata.iconFile) {
      report('icon', pluginPath);
      try {
        iconDataUrl = await readIcon(pluginPath, metadata.iconFile);
      } catch {
        /* Optional artwork never aborts a scan. */
      }
    }
    const architecture = await readBundleArchitecture(
      pluginPath,
      metadata.name,
    );
    signal?.throwIfAborted();
    report('size', pluginPath);
    const apparentSizeBytes = await getDirectorySize(pluginPath);
    installations.push({
      id: `${root.format}:${pluginPath}`,
      name: metadata.name,
      format: root.format,
      scope: root.scope,
      path: pluginPath,
      version: metadata.version,
      vendor: metadata.vendor,
      bundleIdentifier: metadata.bundleIdentifier,
      architecture,
      apparentSizeBytes,
      signed: null,
      confidence: metadata.bundleIdentifier ? 'high' : 'medium',
      state: 'installed',
      iconDataUrl,
      addedAt,
    });
    report('size', pluginPath);
  }
  return installations;
}
