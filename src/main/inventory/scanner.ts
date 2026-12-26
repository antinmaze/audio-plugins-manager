import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { scanRootPlugins, type RootScanner } from './scan-root';
import type {
  InventoryScanProgress,
  InventorySummary,
  PluginFormat,
  PluginScope,
} from '../../shared/plugin';

export { detectArchitecture } from './scan-root';

export interface ScanRoot {
  path: string;
  scope: PluginScope;
  format: PluginFormat;
  extensions: string[];
}

const home = os.homedir();

export const scanRoots: ScanRoot[] = [
  {
    path: '/Library/Audio/Plug-Ins/Components',
    scope: 'System',
    format: 'AU',
    extensions: ['.component'],
  },
  {
    path: path.join(home, 'Library/Audio/Plug-Ins/Components'),
    scope: 'User',
    format: 'AU',
    extensions: ['.component'],
  },
  {
    path: '/Library/Audio/Plug-Ins/VST',
    scope: 'System',
    format: 'VST2',
    extensions: ['.vst', '.vstbundle'],
  },
  {
    path: path.join(home, 'Library/Audio/Plug-Ins/VST'),
    scope: 'User',
    format: 'VST2',
    extensions: ['.vst', '.vstbundle'],
  },
  {
    path: '/Library/Audio/Plug-Ins/VST3',
    scope: 'System',
    format: 'VST3',
    extensions: ['.vst3'],
  },
  {
    path: path.join(home, 'Library/Audio/Plug-Ins/VST3'),
    scope: 'User',
    format: 'VST3',
    extensions: ['.vst3'],
  },
  {
    path: '/Library/Audio/Plug-Ins/CLAP',
    scope: 'System',
    format: 'CLAP',
    extensions: ['.clap'],
  },
  {
    path: path.join(home, 'Library/Audio/Plug-Ins/CLAP'),
    scope: 'User',
    format: 'CLAP',
    extensions: ['.clap'],
  },
  {
    path: '/Library/Application Support/Avid/Audio/Plug-Ins',
    scope: 'System',
    format: 'AAX',
    extensions: ['.aaxplugin'],
  },
  {
    path: path.join(home, 'Library/Application Support/Avid/Audio/Plug-Ins'),
    scope: 'User',
    format: 'AAX',
    extensions: ['.aaxplugin'],
  },
];

// Bound both filesystem pressure and the number of native worker threads.
const MAX_CONCURRENT_ROOTS = 4;

async function mapRoots<T>(
  roots: readonly ScanRoot[],
  action: (root: ScanRoot, index: number, signal: AbortSignal) => Promise<T>,
): Promise<T[]> {
  const results: T[] = [];
  const controller = new AbortController();
  let nextIndex = 0;
  const runners = Array.from(
    { length: Math.min(MAX_CONCURRENT_ROOTS, roots.length) },
    async () => {
      while (!controller.signal.aborted && nextIndex < roots.length) {
        const index = nextIndex++;
        try {
          results[index] = await action(roots[index], index, controller.signal);
        } catch (error) {
          if (!controller.signal.aborted) controller.abort(error);
          throw error;
        }
      }
    },
  );
  // Never release the scan/mutation lock while sibling workers are still alive.
  await Promise.allSettled(runners);
  controller.signal.throwIfAborted();
  return results;
}

export interface ScanOptions {
  onProgress?: (progress: InventoryScanProgress) => void;
  readIcon?: (
    bundlePath: string,
    iconFile: string | null,
  ) => Promise<string | null>;
  // Internal injection point for fixture tests; never accepted from renderer IPC.
  roots?: readonly ScanRoot[];
  // The Electron main process injects the native-thread implementation.
  scanRoot?: RootScanner;
}

export async function scanInstalledPlugins({
  onProgress,
  readIcon,
  roots = scanRoots,
  scanRoot = scanRootPlugins,
}: ScanOptions = {}): Promise<InventorySummary> {
  let completedRoots = 0;
  let completedPlugins = 0;
  let totalPlugins: number | null = null;

  const report = (
    phase: InventoryScanProgress['phase'],
    currentPath: string | null,
    currentFormat: PluginFormat | null,
  ): void => {
    onProgress?.({
      phase,
      completedRoots,
      totalRoots: roots.length,
      completedPlugins,
      totalPlugins,
      currentPath,
      currentFormat,
    });
  };

  // Enumerate first: a plugin count is only meaningful once the total is known.
  const discoveries = await mapRoots(roots, async (root) => {
    const pluginPaths: string[] = [];
    let existing = false;
    let warning: string | null = null;
    report('discovering', root.path, root.format);
    try {
      const entries = await fs.readdir(root.path, { withFileTypes: true });
      existing = true;
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        if (!entry.isDirectory() && !entry.isFile()) continue;
        if (!root.extensions.includes(path.extname(entry.name).toLowerCase()))
          continue;
        pluginPaths.push(path.join(root.path, entry.name));
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        warning = `Could not read ${root.path}: ${error instanceof Error ? error.message : 'unknown error'}`;
      }
    }
    completedRoots += 1;
    report('discovering', root.path, root.format);
    return { pluginPaths, existing, warning };
  });
  totalPlugins = discoveries.reduce(
    (total, item) => total + item.pluginPaths.length,
    0,
  );
  const byRoot = await mapRoots(roots, async (root, index, signal) => {
    const { pluginPaths } = discoveries[index];
    if (!pluginPaths.length) return [];
    let localCompleted = 0;
    return scanRoot({
      root,
      pluginPaths,
      readIcon,
      signal,
      onProgress: (progress) => {
        completedPlugins += progress.completedPlugins - localCompleted;
        localCompleted = progress.completedPlugins;
        report(progress.phase, progress.currentPath, root.format);
      },
    });
  });
  const installations = byRoot.flat();

  installations.sort((a, b) => a.name.localeCompare(b.name));
  report('complete', null, null);
  return {
    scannedRoots: roots
      .filter((_, index) => discoveries[index].existing)
      .map((root) => root.path),
    installations,
    warnings: discoveries.flatMap((item) =>
      item.warning ? [item.warning] : [],
    ),
  };
}
