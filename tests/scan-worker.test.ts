import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { scanRootInWorker } from '../src/main/inventory/scan-worker';
import {
  scanInstalledPlugins,
  type ScanRoot,
} from '../src/main/inventory/scanner';
import type { RootScanProgress } from '../src/main/inventory/scan-root';
import type { InventoryScanProgress } from '../src/shared/plugin';

describe('native inventory workers', () => {
  let directory: string;
  let workerPath: string;
  let root: ScanRoot;
  let pluginPath: string;

  beforeAll(async () => {
    directory = await fs.mkdtemp(
      path.join(os.tmpdir(), 'inventory-worker-test-'),
    );
    workerPath = path.join(directory, 'inventory-worker.cjs');
    await build({
      configFile: false,
      logLevel: 'silent',
      build: {
        outDir: directory,
        emptyOutDir: false,
        lib: {
          entry: path.resolve('src/main/inventory/inventory-worker.ts'),
          formats: ['cjs'],
          fileName: () => 'inventory-worker.cjs',
        },
        rollupOptions: { external: (id) => id.startsWith('node:') },
      },
    });
    root = {
      path: path.join(directory, 'AU'),
      format: 'AU',
      scope: 'User',
      extensions: ['.component'],
    };
    pluginPath = path.join(root.path, 'Room.component');
    const contents = path.join(pluginPath, 'Contents');
    await fs.mkdir(contents, { recursive: true });
    await fs.writeFile(
      path.join(contents, 'Info.plist'),
      '<plist version="1.0"><dict><key>CFBundleName</key><string>Room</string><key>CFBundleVersion</key><string>1.2</string><key>CFBundleIdentifier</key><string>com.example.room</string><key>CFBundleIconFile</key><string>icon.png</string></dict></plist>',
    );
    await fs.writeFile(path.join(contents, 'payload.bin'), 'fixture payload');
  });

  afterAll(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });

  it('scans real bundle files in a compiled Node worker and forwards progress', async () => {
    const updates: RootScanProgress[] = [];
    const installations = await scanRootInWorker(workerPath, {
      root,
      pluginPaths: [pluginPath],
      onProgress: (progress) => updates.push(progress),
    });
    expect(installations).toHaveLength(1);
    expect(installations[0]).toMatchObject({
      id: `AU:${pluginPath}`,
      name: 'Room',
      format: 'AU',
      scope: 'User',
      signed: null,
    });
    expect(installations[0].apparentSizeBytes).toBeGreaterThan(0);
    expect(updates[0]).toMatchObject({
      phase: 'metadata',
      completedPlugins: 0,
      currentPath: pluginPath,
    });
    expect(updates.at(-1)).toMatchObject({
      phase: 'size',
      completedPlugins: 1,
    });
  });

  it.runIf(process.platform === 'darwin')(
    'keeps icon decoding outside the worker and tolerates icon failures',
    async () => {
      let iconArguments: unknown[] = [];
      const installations = await scanRootInWorker(workerPath, {
        root,
        pluginPaths: [pluginPath],
        readIcon: async (...args) => {
          iconArguments = args;
          return 'data:image/png;base64,AAAA';
        },
      });
      expect(iconArguments).toEqual([pluginPath, 'icon.png']);
      expect(installations[0]).toMatchObject({
        iconDataUrl: 'data:image/png;base64,AAAA',
        version: '1.2',
        bundleIdentifier: 'com.example.room',
      });
      const retry = await scanRootInWorker(workerPath, {
        root,
        pluginPaths: [pluginPath],
        readIcon: async () => {
          throw new Error('Invalid artwork');
        },
      });
      expect(retry[0].iconDataUrl).toBeNull();
    },
  );

  it('aggregates multiple real format workers without dropping plugins or progress', async () => {
    const vstRoot: ScanRoot = {
      ...root,
      path: path.join(directory, 'VST3'),
      format: 'VST3',
      extensions: ['.vst3'],
    };
    await fs.mkdir(path.join(vstRoot.path, 'Echo.vst3'), { recursive: true });
    const updates: InventoryScanProgress[] = [];
    const result = await scanInstalledPlugins({
      roots: [root, vstRoot],
      onProgress: (progress) => updates.push(progress),
      scanRoot: (options) => scanRootInWorker(workerPath, options),
    });
    expect(result.installations.map((item) => item.format)).toEqual([
      'VST3',
      'AU',
    ]);
    const counts = updates.map((update) => update.completedPlugins);
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
    expect(updates.at(-1)).toMatchObject({
      phase: 'complete',
      completedPlugins: 2,
      totalPlugins: 2,
      completedRoots: 2,
    });
  });

  it('scans a multi-gigabyte executable in a real worker without decoding its contents', async () => {
    const largeBundle = path.join(directory, 'Large.component');
    const macos = path.join(largeBundle, 'Contents', 'MacOS');
    await fs.mkdir(macos, { recursive: true });
    const file = await fs.open(path.join(macos, 'Large'), 'w');
    try {
      const header = Buffer.alloc(32);
      header.writeUInt32LE(0xfeedfacf, 0);
      header.writeUInt32LE(0x0100000c, 4);
      await file.write(header);
      await file.truncate(3 * 1024 * 1024 * 1024);
    } finally {
      await file.close();
    }
    const installations = await scanRootInWorker(workerPath, {
      root,
      pluginPaths: [largeBundle],
    });
    expect(installations[0]).toMatchObject({
      name: 'Large',
      architecture: 'Apple Silicon',
      apparentSizeBytes: 3 * 1024 * 1024 * 1024,
    });
  });

  it.runIf(process.platform === 'darwin')(
    'runs four native workers concurrently while limiting filesystem pressure',
    async () => {
      const roots: ScanRoot[] = [];
      for (let index = 0; index < 6; index += 1) {
        const rootPath = path.join(directory, `parallel-${index}`);
        await fs.cp(pluginPath, path.join(rootPath, 'Room.component'), {
          recursive: true,
        });
        roots.push({ ...root, path: rootPath });
      }
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let active = 0;
      let peak = 0;
      const scan = scanInstalledPlugins({
        roots,
        scanRoot: (options) => scanRootInWorker(workerPath, options),
        readIcon: async () => {
          active += 1;
          peak = Math.max(peak, active);
          await gate;
          active -= 1;
          return 'data:image/png;base64,AAAA';
        },
      });
      try {
        await vi.waitFor(() => expect(active).toBe(4));
      } finally {
        release();
        await scan;
      }
      const result = await scan;
      expect(peak).toBe(4);
      expect(result.installations).toHaveLength(6);
      expect(
        result.installations.every(
          (item) => item.iconDataUrl === 'data:image/png;base64,AAAA',
        ),
      ).toBe(true);
    },
  );

  it('rejects a missing worker entry rather than hanging or returning an empty inventory', async () => {
    await expect(
      scanRootInWorker(path.join(directory, 'missing.cjs'), {
        root,
        pluginPaths: [pluginPath],
      }),
    ).rejects.toThrow(/Cannot find module/);
  });

  it('rejects a worker that exits successfully without sending its inventory', async () => {
    const exitingWorker = path.join(directory, 'exit.cjs');
    await fs.writeFile(exitingWorker, 'process.exit(0);');
    await expect(
      scanRootInWorker(exitingWorker, { root, pluginPaths: [pluginPath] }),
    ).rejects.toThrow(/exited.*0/);
  });

  it('propagates a worker crash instead of reporting a successful scan', async () => {
    const crashingWorker = path.join(directory, 'crash.cjs');
    await fs.writeFile(
      crashingWorker,
      'throw new Error("Fixture worker crashed");',
    );
    await expect(
      scanRootInWorker(crashingWorker, { root, pluginPaths: [pluginPath] }),
    ).rejects.toThrow('Fixture worker crashed');
  });

  it('terminates an active worker on abort', async () => {
    const waitingWorker = path.join(directory, 'waiting.cjs');
    await fs.writeFile(waitingWorker, 'setInterval(() => {}, 1000);');
    const controller = new AbortController();
    const scan = scanRootInWorker(waitingWorker, {
      root,
      pluginPaths: [pluginPath],
      signal: controller.signal,
    });
    controller.abort(new Error('Stop fixture scan'));
    await expect(scan).rejects.toThrow('Stop fixture scan');
  });

  it.runIf(process.platform === 'darwin')(
    'aborts even while a worker awaits an icon reply',
    async () => {
      const controller = new AbortController();
      let started!: () => void;
      const iconRequested = new Promise<void>((resolve) => {
        started = resolve;
      });
      const scan = scanRootInWorker(workerPath, {
        root,
        pluginPaths: [pluginPath],
        signal: controller.signal,
        readIcon: () => {
          started();
          return new Promise(() => {});
        },
      });
      const rejection = expect(scan).rejects.toThrow('Stop pending artwork');
      await iconRequested;
      controller.abort(new Error('Stop pending artwork'));
      await rejection;
    },
  );

  it('propagates progress listener failures and terminates the worker', async () => {
    await expect(
      scanRootInWorker(workerPath, {
        root,
        pluginPaths: [pluginPath],
        onProgress: () => {
          throw new Error('Fixture progress failed');
        },
      }),
    ).rejects.toThrow('Fixture progress failed');
  });
});
