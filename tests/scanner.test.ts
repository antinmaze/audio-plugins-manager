import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  detectArchitecture,
  scanInstalledPlugins,
  type ScanRoot,
} from '../src/main/inventory/scanner';
import type { InventoryScanProgress } from '../src/shared/plugin';

describe('detectArchitecture', () => {
  it('recognizes Apple Silicon binaries', () => {
    expect(detectArchitecture('Mach-O arm64 executable')).toBe('Apple Silicon');
  });

  it('recognizes Intel binaries', () => {
    expect(detectArchitecture('Mach-O x86_64 executable')).toBe('Intel');
  });

  it('recognizes universal binaries', () => {
    expect(detectArchitecture('Mach-O arm64 x86_64 universal')).toBe(
      'Universal',
    );
  });

  it('does not guess from unrelated text', () => {
    expect(detectArchitecture('plain resource bundle')).toBe('Unknown');
  });
});

describe('scan progress', () => {
  let directory: string;
  let root: ScanRoot;

  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-scan-test-'));
    root = {
      path: directory,
      scope: 'User',
      format: 'AU',
      extensions: ['.component'],
    };
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(directory, { recursive: true, force: true });
  });

  it('reports real discovery and per-plugin work before completing the scan', async () => {
    for (const name of ['Room', 'Echo']) {
      const contents = path.join(directory, `${name}.component`, 'Contents');
      await fs.mkdir(contents, { recursive: true });
      await fs.writeFile(
        path.join(contents, 'Info.plist'),
        `<plist><dict><key>CFBundleName</key><string>${name}</string></dict></plist>`,
      );
    }
    await fs.mkdir(path.join(directory, 'NotAPlugin'));
    await fs.symlink(
      path.join(directory, 'Echo.component'),
      path.join(directory, 'Link.component'),
    );
    const updates: InventoryScanProgress[] = [];
    const result = await scanInstalledPlugins({
      roots: [root],
      onProgress: (progress) => updates.push(progress),
    });

    expect(result.installations).toHaveLength(2);
    expect(updates[0]).toMatchObject({
      phase: 'discovering',
      completedRoots: 0,
      totalRoots: 1,
      totalPlugins: null,
      completedPlugins: 0,
    });
    const metadata = updates.filter((update) => update.phase === 'metadata');
    expect(metadata.map((update) => update.completedPlugins)).toEqual([0, 1]);
    expect(
      metadata.every(
        (update) =>
          update.totalPlugins === 2 &&
          update.currentFormat === 'AU' &&
          update.currentPath?.endsWith('.component'),
      ),
    ).toBe(true);
    expect(
      updates.filter(
        (update) => update.phase === 'size' && update.completedPlugins === 0,
      ),
    ).toHaveLength(1);
    expect(updates.at(-1)).toEqual({
      phase: 'complete',
      completedRoots: 1,
      totalRoots: 1,
      completedPlugins: 2,
      totalPlugins: 2,
      currentPath: null,
      currentFormat: null,
    });
    const counts = updates.map((update) => update.completedPlugins);
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
  });

  it('completes explicitly for empty and missing folders', async () => {
    const updates: InventoryScanProgress[] = [];
    const result = await scanInstalledPlugins({
      roots: [root, { ...root, path: path.join(directory, 'missing') }],
      onProgress: (progress) => updates.push(progress),
    });
    expect(result.installations).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.scannedRoots).toEqual([directory]);
    expect(updates.at(-1)).toMatchObject({
      phase: 'complete',
      completedRoots: 2,
      totalRoots: 2,
      completedPlugins: 0,
      totalPlugins: 0,
    });
  });

  it('reads architecture from a binary Mach-O header instead of decoding executable text', async () => {
    const bundlePath = path.join(directory, 'Intel.component');
    await fs.mkdir(path.join(bundlePath, 'Contents', 'MacOS'), {
      recursive: true,
    });
    const header = Buffer.alloc(32);
    header.writeUInt32LE(0xfeedfacf, 0);
    header.writeUInt32LE(0x01000007, 4);
    await fs.writeFile(
      path.join(bundlePath, 'Contents', 'MacOS', 'Intel'),
      header,
    );
    const result = await scanInstalledPlugins({ roots: [root] });
    expect(result.installations[0].architecture).toBe('Intel');
  });

  it('does not infer architecture from text inside an executable payload', async () => {
    const bundlePath = path.join(directory, 'Payload.component');
    await fs.mkdir(path.join(bundlePath, 'Contents', 'MacOS'), {
      recursive: true,
    });
    const binary = path.join(bundlePath, 'Contents', 'MacOS', 'Payload');
    const file = await fs.open(binary, 'w');
    try {
      await file.truncate(1024 * 1024);
      await file.write(Buffer.from('arm64'), 0, 5, 1024 * 1024 - 5);
    } finally {
      await file.close();
    }
    const result = await scanInstalledPlugins({ roots: [root] });
    expect(result.installations[0].architecture).toBe('Unknown');
    expect(result.installations[0].apparentSizeBytes).toBe(1024 * 1024);
  });

  it('starts discovery in independent directories concurrently', async () => {
    const roots: ScanRoot[] = [];
    for (const format of ['AU', 'VST2', 'VST3', 'CLAP'] as const) {
      const rootPath = path.join(directory, format);
      await fs.mkdir(rootPath);
      roots.push({ ...root, path: rootPath, format });
    }
    const updates: InventoryScanProgress[] = [];
    const scan = scanInstalledPlugins({
      roots,
      onProgress: (progress) => updates.push(progress),
    });
    // All independent reads must start before the first readdir resolves.
    const startedFormats = updates.map((update) => update.currentFormat);
    const result = await scan;
    expect(startedFormats).toEqual(['AU', 'VST2', 'VST3', 'CLAP']);
    expect(result.scannedRoots).toEqual(roots.map((item) => item.path));
    expect(updates.at(-1)).toMatchObject({ completedRoots: 4 });
  });

  it.runIf(process.platform === 'darwin')(
    'scans at most four directories concurrently with global monotonic progress',
    async () => {
      const roots: ScanRoot[] = [];
      for (let index = 0; index < 6; index += 1) {
        const rootPath = path.join(directory, `root-${index}`);
        await fs.mkdir(rootPath);
        roots.push({ ...root, path: rootPath });
        for (const name of ['Echo', 'Room']) {
          const contents = path.join(rootPath, `${name}.component`, 'Contents');
          await fs.mkdir(contents, { recursive: true });
          await fs.writeFile(
            path.join(contents, 'Info.plist'),
            `<plist version="1.0"><dict><key>CFBundleName</key><string>${name}</string><key>CFBundleIconFile</key><string>icon.png</string></dict></plist>`,
          );
        }
      }
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const activeDirectories = new Set<string>();
      let maximumActive = 0;
      let overlappedWithinDirectory = false;
      const updates: InventoryScanProgress[] = [];
      const scan = scanInstalledPlugins({
        roots,
        onProgress: (progress) => updates.push(progress),
        readIcon: async (bundlePath) => {
          const rootPath = path.dirname(bundlePath);
          if (activeDirectories.has(rootPath)) overlappedWithinDirectory = true;
          activeDirectories.add(rootPath);
          maximumActive = Math.max(maximumActive, activeDirectories.size);
          await gate;
          activeDirectories.delete(rootPath);
          return 'data:image/png;base64,AAAA';
        },
      });
      try {
        await vi.waitFor(() => expect(activeDirectories.size).toBe(4));
      } finally {
        release();
        // Always finish the real reads before fixture cleanup, including RED.
        await scan;
      }
      const result = await scan;
      expect(maximumActive).toBe(4);
      expect(overlappedWithinDirectory).toBe(false);
      expect(result.installations).toHaveLength(12);
      expect(new Set(result.installations.map((item) => item.id)).size).toBe(
        12,
      );
      expect(result.installations.map((item) => item.name)).toEqual([
        ...Array<string>(6).fill('Echo'),
        ...Array<string>(6).fill('Room'),
      ]);
      const counts = updates.map((update) => update.completedPlugins);
      expect(counts).toEqual([...counts].sort((a, b) => a - b));
      expect(
        updates.filter((update) => update.phase === 'complete'),
      ).toHaveLength(1);
      expect(
        updates
          .filter((update) => update.phase !== 'discovering')
          .every(
            (update) =>
              update.totalPlugins === 12 && update.completedRoots === 6,
          ),
      ).toBe(true);
      expect(updates.at(-1)).toMatchObject({
        completedPlugins: 12,
        totalPlugins: 12,
      });
    },
  );

  it('reports the filesystem birth time, never mtime as an installation date', async () => {
    const bundlePath = path.join(directory, 'Date.component');
    await fs.mkdir(bundlePath);
    // macOS may also lower birthtime when mtime is set before creation.
    // A future mtime distinguishes the fields without altering birthtime.
    const modified = new Date('2040-01-01T00:00:00Z');
    await fs.utimes(bundlePath, modified, modified);
    const stat = await fs.lstat(bundlePath);
    const result = await scanInstalledPlugins({ roots: [root] });
    expect(result.installations[0].addedAt).toBe(
      stat.birthtimeMs > 0 ? stat.birthtime.toISOString() : null,
    );
    expect(result.installations[0].addedAt).not.toBe(modified.toISOString());
  });

  it('does not invent a date when birth time is unavailable', async () => {
    const bundlePath = path.join(directory, 'Date.component');
    await fs.mkdir(bundlePath);
    const stat = await fs.lstat(bundlePath);
    stat.birthtimeMs = 0;
    vi.spyOn(fs, 'lstat').mockResolvedValue(stat);
    const result = await scanInstalledPlugins({ roots: [root] });
    expect(result.installations[0].addedAt).toBeNull();
  });

  it.runIf(process.platform === 'darwin')(
    'reports optional icon work and keeps scanning if artwork fails',
    async () => {
      const contents = path.join(directory, 'Room.component', 'Contents');
      await fs.mkdir(contents, { recursive: true });
      await fs.writeFile(
        path.join(contents, 'Info.plist'),
        '<plist version="1.0"><dict><key>CFBundleIconFile</key><string>Room.icns</string></dict></plist>',
      );
      const readIcon = vi.fn().mockResolvedValue('data:image/png;base64,AAAA');
      const updates: InventoryScanProgress[] = [];
      const result = await scanInstalledPlugins({
        roots: [root],
        readIcon,
        onProgress: (progress) => updates.push(progress),
      });
      expect(readIcon).toHaveBeenCalledWith(
        path.dirname(contents),
        'Room.icns',
      );
      expect(result.installations[0].iconDataUrl).toBe(
        'data:image/png;base64,AAAA',
      );
      expect(updates.some((update) => update.phase === 'icon')).toBe(true);
      readIcon.mockRejectedValueOnce(new Error('Invalid icon'));
      const retry = await scanInstalledPlugins({ roots: [root], readIcon });
      expect(retry.installations).toHaveLength(1);
      expect(retry.installations[0].iconDataUrl).toBeNull();
    },
  );

  it('reports unreadable folders without losing the terminal progress event', async () => {
    vi.spyOn(fs, 'readdir').mockRejectedValueOnce(
      Object.assign(new Error('Permission denied'), { code: 'EACCES' }),
    );
    const updates: InventoryScanProgress[] = [];
    const result = await scanInstalledPlugins({
      roots: [root],
      onProgress: (progress) => updates.push(progress),
    });
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('Permission denied');
    expect(updates.at(-1)).toMatchObject({
      phase: 'complete',
      completedRoots: 1,
      completedPlugins: 0,
      totalPlugins: 0,
    });
  });

  it('aborts sibling scans and waits for their cleanup before rejecting', async () => {
    const secondRoot: ScanRoot = {
      ...root,
      path: path.join(directory, 'VST3'),
      format: 'VST3',
      extensions: ['.vst3'],
    };
    await fs.mkdir(path.join(directory, 'Room.component'));
    await fs.mkdir(path.join(secondRoot.path, 'Echo.vst3'), {
      recursive: true,
    });
    let releaseFailure!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFailure = resolve;
    });
    let siblingStarted = false;
    let siblingCleaned = false;
    const updates: InventoryScanProgress[] = [];
    const scan = scanInstalledPlugins({
      roots: [root, secondRoot],
      onProgress: (progress) => updates.push(progress),
      scanRoot: async ({ root: current, signal }) => {
        if (current.format === 'AU') {
          await gate;
          throw new Error('Fixture scan failed');
        }
        siblingStarted = true;
        try {
          await new Promise<void>((_, reject) => {
            signal!.addEventListener('abort', () => reject(signal!.reason), {
              once: true,
            });
          });
        } finally {
          // A sibling may need asynchronous cleanup before the global lock is safe.
          await new Promise<void>((resolve) => setImmediate(resolve));
          siblingCleaned = true;
        }
        return [];
      },
    });
    const rejection = expect(scan).rejects.toThrow('Fixture scan failed');
    try {
      await vi.waitFor(() => expect(siblingStarted).toBe(true));
    } finally {
      releaseFailure();
      await rejection;
    }
    expect(siblingCleaned).toBe(true);
    expect(updates.some((update) => update.phase === 'complete')).toBe(false);
  });
});
