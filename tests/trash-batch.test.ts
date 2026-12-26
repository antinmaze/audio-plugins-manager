import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScanRoot } from '../src/main/inventory/scanner';
import { PluginTrash } from '../src/main/trash/plugin-trash';
import type { PluginInstallation } from '../src/shared/plugin';
import type { TrashProgress, TrashSummary } from '../src/shared/trash';

interface TreeNode {
  kind: 'directory' | 'file' | 'symlink';
  mode: number;
  dev: number;
  ino: number;
  bytes?: Buffer;
  target?: string;
}

// Inspect only isolated fixtures, without following symbolic links.
async function tree(directory: string): Promise<Record<string, TreeNode>> {
  const result: Record<string, TreeNode> = {};
  async function visit(file: string, relative: string): Promise<void> {
    const stat = await fs.lstat(file);
    const node: TreeNode = {
      kind: stat.isSymbolicLink()
        ? 'symlink'
        : stat.isDirectory()
          ? 'directory'
          : 'file',
      mode: stat.mode & 0o777,
      dev: stat.dev,
      ino: stat.ino,
    };
    result[relative] = node;
    if (node.kind === 'symlink') node.target = await fs.readlink(file);
    else if (node.kind === 'file') node.bytes = await fs.readFile(file);
    else {
      for (const name of (await fs.readdir(file)).sort()) {
        await visit(path.join(file, name), path.join(relative, name));
      }
    }
  }
  await visit(directory, '');
  return result;
}

async function expectMissing(file: string): Promise<void> {
  await expect(fs.lstat(file)).rejects.toMatchObject({ code: 'ENOENT' });
}

function filesystemError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`Injected ${code}`), { code });
}

const invalidInputs: {
  name: string;
  value: (id: string) => unknown;
}[] = [
  { name: 'empty selection', value: () => [] },
  // The raw selection limit applies even when all 1001 IDs are duplicates.
  { name: 'more than 1000 IDs', value: (id) => Array(1001).fill(id) },
  { name: 'null selection', value: () => null },
  { name: 'undefined selection', value: () => undefined },
  { name: 'string instead of an array', value: (id) => id },
  { name: 'number instead of an array', value: () => 1 },
  { name: 'boolean instead of an array', value: () => false },
  { name: 'array-like object', value: (id) => ({ 0: id, length: 1 }) },
  { name: 'set instead of an array', value: (id) => new Set([id]) },
  { name: 'empty ID', value: (id) => [id, ''] },
  { name: 'oversized ID', value: (id) => [id, 'x'.repeat(4097)] },
  { name: 'null ID', value: (id) => [id, null] },
  { name: 'undefined ID', value: (id) => [id, undefined] },
  { name: 'numeric ID', value: (id) => [id, 42] },
  { name: 'boolean ID', value: (id) => [id, true] },
  { name: 'object ID', value: (id) => [id, { id }] },
  { name: 'nested array ID', value: (id) => [id, [id]] },
];

describe('PluginTrash.moveMany with isolated filesystem fixtures', () => {
  let directory: string;
  let root: ScanRoot;
  let roots: ScanRoot[];
  let vault: string;
  let service: PluginTrash;

  beforeEach(async () => {
    // macOS may expose /var through a symlink to /private/var.
    directory = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-trash-batch-test-')),
    );
    root = {
      path: path.join(directory, 'plugins'),
      scope: 'User',
      format: 'AU',
      extensions: ['.component'],
    };
    roots = [root];
    await fs.mkdir(root.path);
    vault = path.join(directory, 'Trash');
    service = new PluginTrash(vault, roots);
    vi.spyOn(fs, 'rm');
  });

  afterEach(async () => {
    try {
      // Batch operations, recovery, and restore must never delete payloads.
      expect(fs.rm).not.toHaveBeenCalled();
    } finally {
      // Cleanup is intentionally outside every fault injection/deletion spy.
      vi.restoreAllMocks();
      if (directory) await fs.rm(directory, { recursive: true, force: true });
    }
  });

  async function bundle(name: string): Promise<PluginInstallation> {
    const bundlePath = path.join(root.path, `${name}.component`);
    const resources = path.join(bundlePath, 'Contents', 'Resources');
    const executable = path.join(bundlePath, 'Contents', 'MacOS', name);
    const bytes = Buffer.from([0, 1, 13, 10, 127, 128, 254, 255]);
    await fs.mkdir(path.join(resources, 'Presets'), { recursive: true });
    await fs.mkdir(path.join(resources, 'Empty'));
    await fs.mkdir(path.dirname(executable));
    await fs.writeFile(executable, bytes);
    await fs.writeFile(path.join(resources, 'Presets', 'Factory.bin'), bytes);
    await fs.writeFile(path.join(resources, '日本語.txt'), `${name}\n`);
    await fs.writeFile(
      path.join(bundlePath, 'Contents', 'Info.plist'),
      '<plist>Isolated batch fixture only</plist>',
    );
    await fs.symlink(
      'Presets/Factory.bin',
      path.join(resources, 'Default.bin'),
    );
    await fs.chmod(bundlePath, 0o750);
    await fs.chmod(executable, 0o755);
    await fs.chmod(path.join(resources, 'Presets', 'Factory.bin'), 0o640);
    return {
      id: `AU:${bundlePath}`,
      name,
      format: 'AU',
      scope: 'User',
      path: bundlePath,
      version: '1.2.3',
      vendor: 'Batch Fixture Vendor',
      bundleIdentifier: `test.batch.${name.toLowerCase()}`,
      architecture: 'Universal',
      apparentSizeBytes: 123,
      signed: null,
      confidence: 'high',
      state: 'installed',
      iconDataUrl: null,
      addedAt: '2026-01-02T03:04:05.000Z',
    };
  }

  function payloadPath(id: string): string {
    return path.join(vault, id, 'payload');
  }

  function entryFor(summary: TrashSummary, plugin: PluginInstallation) {
    const entry = summary.entries.find((item) => item.plugin.id === plugin.id);
    expect(entry).toBeDefined();
    return entry!;
  }

  it('moves three bundles with their complete bytes, metadata, links, and identities preserved', async () => {
    const plugins = await Promise.all(
      ['Echo', 'Room', 'Plate'].map((name) => bundle(name)),
    );
    const originals = await Promise.all(
      plugins.map((plugin) => tree(plugin.path)),
    );
    await service.registerInventory(plugins);

    const result = await service.moveMany(plugins.map((plugin) => plugin.id));

    expect(result.moved).toEqual(plugins);
    expect(result.failures).toEqual([]);
    expect(result.refreshError).toBeNull();
    expect(result.summary).not.toBeNull();
    expect(result.summary!.warnings).toEqual([]);
    expect(result.summary!.entries).toHaveLength(3);
    expect(new Set(result.summary!.entries.map((entry) => entry.id)).size).toBe(
      3,
    );
    for (const [index, plugin] of plugins.entries()) {
      const entry = entryFor(result.summary!, plugin);
      expect(entry).toMatchObject({
        plugin,
        status: 'stored',
        canRestore: true,
        issue: null,
      });
      expect(Number.isFinite(Date.parse(entry.trashedAt))).toBe(true);
      await expectMissing(plugin.path);
      expect(await tree(payloadPath(entry.id))).toEqual(originals[index]);
      expect(
        JSON.parse(
          await fs.readFile(path.join(vault, entry.id, 'record.json'), 'utf8'),
        ),
      ).toEqual({
        version: 1,
        id: entry.id,
        plugin,
        identity: {
          dev: originals[index][''].dev,
          ino: originals[index][''].ino,
        },
        trashedAt: entry.trashedAt,
        state: 'stored',
      });
      expect(() => service.getCandidate(plugin.id)).toThrow(/latest scan/);
    }
  });

  it('deduplicates IDs in selection order without attempting a second move', async () => {
    const first = await bundle('Echo');
    const second = await bundle('Room');
    const plugins = [first, second];
    await service.registerInventory(plugins);
    const rename = vi.spyOn(fs, 'rename');
    const updates: TrashProgress[] = [];

    const result = await service.moveMany(
      [first.id, first.id, second.id, first.id, second.id],
      (update) => updates.push(update),
    );

    expect(result.moved).toEqual(plugins);
    expect(result.failures).toEqual([]);
    expect(result.refreshError).toBeNull();
    expect(result.summary!.entries).toHaveLength(2);
    expect(
      rename.mock.calls
        .filter(([source]) =>
          plugins.some((plugin) => plugin.path === String(source)),
        )
        .map(([source]) => String(source)),
    ).toEqual(plugins.map((plugin) => plugin.path));
    expect(updates.every((update) => update.total === 2)).toBe(true);
    expect(updates.at(-1)).toEqual({
      phase: 'complete',
      completed: 2,
      total: 2,
      currentName: null,
    });

    const renameCount = rename.mock.calls.length;
    const retried = await service.moveMany([first.id, second.id, first.id]);
    expect(retried.moved).toEqual([]);
    expect(retried.failures.map(({ id }) => id)).toEqual([first.id, second.id]);
    expect(retried.summary).toEqual(result.summary);
    expect(rename).toHaveBeenCalledTimes(renameCount);
  });

  it('continues past interleaved EACCES and EXDEV source renames and persists partial success', async () => {
    const plugins = await Promise.all(
      ['First', 'Denied', 'Middle', 'CrossVolume', 'Last'].map((name) =>
        bundle(name),
      ),
    );
    const originals = await Promise.all(
      plugins.map((plugin) => tree(plugin.path)),
    );
    await service.registerInventory(plugins);
    const rename = fs.rename.bind(fs);
    const failingPaths = new Map([
      [plugins[1].path, 'EACCES'],
      [plugins[3].path, 'EXDEV'],
    ]);
    const spy = vi
      .spyOn(fs, 'rename')
      .mockImplementation(async (source, destination) => {
        // Journal renames must succeed; fail only these exact source bundles.
        const code = failingPaths.get(String(source));
        if (code) throw filesystemError(code);
        await rename(source, destination);
      });

    const result = await service.moveMany(plugins.map((plugin) => plugin.id));
    const successful = [plugins[0], plugins[2], plugins[4]];

    expect(result.moved).toEqual(successful);
    expect(result.failures).toEqual([
      {
        id: plugins[1].id,
        name: plugins[1].name,
        error: expect.stringMatching(
          /macOS denied access.*No administrator escalation/,
        ),
      },
      {
        id: plugins[3].id,
        name: plugins[3].name,
        error: expect.stringMatching(
          /different volumes.*not moved.*cross-volume copying is not supported/,
        ),
      },
    ]);
    expect(result.refreshError).toBeNull();
    expect(result.summary!.entries).toHaveLength(3);
    expect(result.summary!.warnings).toEqual([]);
    expect(
      spy.mock.calls
        .filter(([source]) =>
          plugins.some((plugin) => plugin.path === String(source)),
        )
        .map(([source]) => String(source)),
    ).toEqual(plugins.map((plugin) => plugin.path));
    for (const [index, plugin] of plugins.entries()) {
      if (failingPaths.has(plugin.path)) {
        expect(await tree(plugin.path)).toEqual(originals[index]);
        expect(service.getCandidate(plugin.id)).toEqual(plugin);
      } else {
        await expectMissing(plugin.path);
        expect(
          await tree(payloadPath(entryFor(result.summary!, plugin).id)),
        ).toEqual(originals[index]);
      }
    }
    spy.mockRestore();

    // A fresh instance has no in-memory inventory to hide persistence defects.
    const reopened = new PluginTrash(vault, roots);
    const recovered = await reopened.list();
    expect(recovered).toEqual(result.summary);
    expect((await fs.readdir(vault)).sort()).toEqual(
      recovered.entries.map(({ id }) => id).sort(),
    );
    for (const plugin of successful) {
      expect(
        (await reopened.restore(entryFor(recovered, plugin).id)).plugin,
      ).toEqual(plugin);
    }
    expect(await reopened.list()).toEqual({ entries: [], warnings: [] });
    for (const [index, plugin] of plugins.entries()) {
      expect(await tree(plugin.path)).toEqual(originals[index]);
    }
  });

  it('returns an unknown ID as an item failure while moving valid selections on both sides', async () => {
    const first = await bundle('Echo');
    const second = await bundle('Room');
    const unknown = `AU:${path.join(root.path, 'NeverScanned.component')}`;
    await service.registerInventory([first, second]);
    const updates: TrashProgress[] = [];

    const result = await service.moveMany(
      [first.id, unknown, second.id, unknown],
      (update) => updates.push(update),
    );

    expect(result.moved).toEqual([first, second]);
    expect(result.failures).toEqual([
      {
        id: unknown,
        name: unknown,
        error: expect.stringMatching(/Scan this plugin again/),
      },
    ]);
    expect(result.refreshError).toBeNull();
    expect(result.summary!.warnings).toEqual([]);
    expect(result.summary!.entries).toHaveLength(2);
    await expectMissing(first.path);
    await expectMissing(second.path);
    await expectMissing(path.join(root.path, 'NeverScanned.component'));
    expect(updates.every((update) => update.total === 3)).toBe(true);
    expect(updates).toContainEqual({
      phase: 'moving',
      completed: 2,
      total: 3,
      currentName: unknown,
    });
    expect(updates.at(-1)).toEqual({
      phase: 'complete',
      completed: 3,
      total: 3,
      currentName: null,
    });
  });

  it('refuses a replacement directory created after registration without relying on inode reuse', async () => {
    const replaced = await bundle('Replaced');
    const valid = await bundle('Valid');
    const original = await tree(replaced.path);
    const validOriginal = await tree(valid.path);
    await service.registerInventory([replaced, valid]);
    const aside = path.join(directory, 'original-bundle');
    // Keep the old directory alive so its inode cannot be reused by mkdir.
    await fs.rename(replaced.path, aside);
    await fs.mkdir(replaced.path);
    await fs.writeFile(
      path.join(replaced.path, 'replacement.bin'),
      Buffer.from([99, 0, 255]),
    );
    const replacement = await tree(replaced.path);
    expect(replacement[''].ino).not.toBe(original[''].ino);

    const result = await service.moveMany([replaced.id, valid.id]);

    expect(result.moved).toEqual([valid]);
    expect(result.failures).toEqual([
      {
        id: replaced.id,
        name: replaced.name,
        error: expect.stringMatching(
          /changed since the scan.*no files were moved/,
        ),
      },
    ]);
    expect(result.refreshError).toBeNull();
    expect(result.summary!.entries).toHaveLength(1);
    expect(await tree(aside)).toEqual(original);
    expect(await tree(replaced.path)).toEqual(replacement);
    expect(
      await tree(payloadPath(entryFor(result.summary!, valid).id)),
    ).toEqual(validOriginal);
  });

  it.each(['before registration', 'after registration'] as const)(
    'rejects a symlink source introduced %s and continues',
    async (timing) => {
      const linked = await bundle('Linked');
      const valid = await bundle('Valid');
      const original = await tree(linked.path);
      const validOriginal = await tree(valid.path);
      if (timing === 'after registration')
        await service.registerInventory([linked, valid]);
      const aside = path.join(directory, 'symlink-target');
      await fs.rename(linked.path, aside);
      await fs.symlink(aside, linked.path);
      const link = await tree(linked.path);
      if (timing === 'before registration')
        await service.registerInventory([linked, valid]);

      const result = await service.moveMany([linked.id, valid.id]);

      expect(result.moved).toEqual([valid]);
      expect(result.failures).toEqual([
        {
          id: linked.id,
          name: timing === 'before registration' ? linked.id : linked.name,
          error: expect.stringMatching(
            timing === 'before registration'
              ? /Scan this plugin again/
              : /changed since the scan/,
          ),
        },
      ]);
      expect(result.refreshError).toBeNull();
      expect(result.summary!.entries).toHaveLength(1);
      expect(await tree(aside)).toEqual(original);
      expect(await tree(linked.path)).toEqual(link);
      expect(
        await tree(payloadPath(entryFor(result.summary!, valid).id)),
      ).toEqual(validOriginal);
    },
  );

  it('recovers all three moved bundles in a new service and restores every original byte', async () => {
    const plugins = await Promise.all(
      ['Echo', 'Room', 'Plate'].map((name) => bundle(name)),
    );
    const originals = await Promise.all(
      plugins.map((plugin) => tree(plugin.path)),
    );
    await service.registerInventory(plugins);
    const result = await service.moveMany(plugins.map(({ id }) => id));
    expect(result.moved).toEqual(plugins);
    expect(result.failures).toEqual([]);
    expect(result.refreshError).toBeNull();
    const reopened = new PluginTrash(vault, roots);
    const recovered = await reopened.list();
    expect(recovered).toEqual(result.summary);
    expect(recovered.entries).toHaveLength(3);

    for (const [index, plugin] of plugins.entries()) {
      const entry = entryFor(recovered, plugin);
      expect(() => reopened.getCandidate(plugin.id)).toThrow(/latest scan/);
      const restored = await reopened.restore(entry.id);
      expect(restored.plugin).toEqual(plugin);
      expect(restored.summary.warnings).toEqual([]);
      expect(restored.summary.entries).toHaveLength(plugins.length - index - 1);
      expect(await tree(plugin.path)).toEqual(originals[index]);
      expect(reopened.getCandidate(plugin.id)).toEqual(plugin);
      await expectMissing(path.join(vault, entry.id));
    }
    expect(await reopened.list()).toEqual({ entries: [], warnings: [] });
    expect(await fs.readdir(vault)).toEqual([]);
  });

  it('reports monotonic unique totals and actual completed attempts, including failed moves', async () => {
    const first = await bundle('First');
    const denied = await bundle('Denied');
    const last = await bundle('Last');
    const plugins = [first, denied, last];
    await service.registerInventory(plugins);
    const rename = fs.rename.bind(fs);
    const settled: string[] = [];
    vi.spyOn(fs, 'rename').mockImplementation(async (source, destination) => {
      const plugin = plugins.find((item) => item.path === String(source));
      if (!plugin) return rename(source, destination);
      try {
        if (plugin.id === denied.id) throw filesystemError('EACCES');
        await rename(source, destination);
      } finally {
        settled.push(plugin.id);
      }
    });
    const observed: {
      update: TrashProgress;
      attempted: number;
      moved: number;
    }[] = [];

    const result = await service.moveMany(
      [first.id, denied.id, first.id, last.id, denied.id],
      (update) => {
        observed.push({
          update: { ...update },
          attempted: settled.length,
          moved: plugins.filter((plugin) => !existsSync(plugin.path)).length,
        });
      },
    );

    expect(result.moved).toEqual([first, last]);
    expect(result.failures.map(({ id }) => id)).toEqual([denied.id]);
    expect(settled).toEqual(plugins.map(({ id }) => id));
    expect(observed.length).toBeGreaterThan(3);
    expect(observed[0].update.completed).toBe(0);
    for (const [index, { update, attempted }] of observed.entries()) {
      expect(update.total).toBe(3);
      expect(update.completed).toBe(attempted);
      expect(update.completed).toBeGreaterThanOrEqual(
        index ? observed[index - 1].update.completed : 0,
      );
      expect(update.completed).toBeLessThanOrEqual(update.total);
    }
    const completedAttempts = observed.filter(
      ({ update }, index) =>
        update.completed > (index ? observed[index - 1].update.completed : 0),
    );
    expect(completedAttempts.map(({ update }) => update.completed)).toEqual([
      1, 2, 3,
    ]);
    expect(completedAttempts.map(({ update }) => update.currentName)).toEqual(
      plugins.map(({ name }) => name),
    );
    expect(completedAttempts.map(({ moved }) => moved)).toEqual([1, 1, 2]);
    expect(
      observed.filter(({ update }) => update.phase === 'complete'),
    ).toEqual([
      {
        update: {
          phase: 'complete',
          completed: 3,
          total: 3,
          currentName: null,
        },
        attempted: 3,
        moved: 2,
      },
    ]);
    expect(observed.at(-1)!.update.phase).toBe('complete');
  });

  it.each([false, true])(
    'returns completed moves when only the final vault listing fails (partial success: %s)',
    async (partial) => {
      const plugins = await Promise.all(
        ['First', 'Middle', 'Last'].map((name) => bundle(name)),
      );
      const originals = await Promise.all(
        plugins.map((plugin) => tree(plugin.path)),
      );
      await service.registerInventory(plugins);
      if (partial) {
        const rename = fs.rename.bind(fs);
        vi.spyOn(fs, 'rename').mockImplementation(
          async (source, destination) => {
            if (String(source) === plugins[1].path)
              throw filesystemError('EXDEV');
            await rename(source, destination);
          },
        );
      }
      const readdir = fs.readdir;
      const originsAtRefresh: boolean[][] = [];
      const listing = vi.spyOn(fs, 'readdir').mockImplementation((...args) => {
        if (String(args[0]) === vault) {
          originsAtRefresh.push(
            plugins.map((plugin) => existsSync(plugin.path)),
          );
          return Promise.reject(filesystemError('EACCES'));
        }
        return readdir(...args);
      });
      const updates: TrashProgress[] = [];

      const result = await service.moveMany(
        plugins.map(({ id }) => id),
        (update) => updates.push(update),
      );

      // init() does not enumerate the vault: this is the single final snapshot.
      expect(listing).toHaveBeenCalledExactlyOnceWith(vault, {
        withFileTypes: true,
      });
      expect(originsAtRefresh).toEqual([[false, partial, false]]);
      expect(result.moved).toEqual(
        partial ? [plugins[0], plugins[2]] : plugins,
      );
      expect(result.failures).toEqual(
        partial
          ? [
              {
                id: plugins[1].id,
                name: plugins[1].name,
                error: expect.stringMatching(/different volumes/),
              },
            ]
          : [],
      );
      expect(result.summary).toBeNull();
      expect(result.refreshError).toMatch(
        /Moves finished.*could not be refreshed.*macOS denied access/,
      );
      expect(updates.at(-1)).toEqual({
        phase: 'complete',
        completed: 3,
        total: 3,
        currentName: null,
      });
      listing.mockRestore();

      const reopened = new PluginTrash(vault, roots);
      const recovered = await reopened.list();
      expect(recovered.warnings).toEqual([]);
      expect(recovered.entries).toHaveLength(result.moved.length);
      for (const plugin of result.moved) {
        const entry = entryFor(recovered, plugin);
        expect(await tree(payloadPath(entry.id))).toEqual(
          originals[plugins.findIndex(({ id }) => id === plugin.id)],
        );
        await reopened.restore(entry.id);
      }
      for (const [index, plugin] of plugins.entries()) {
        expect(await tree(plugin.path)).toEqual(originals[index]);
      }
      expect(await reopened.list()).toEqual({ entries: [], warnings: [] });
    },
  );

  it('holds the exclusive lock while a payload rename is pending and releases it after the batch', async () => {
    const first = await bundle('First');
    const second = await bundle('Second');
    await service.registerInventory([first, second]);
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const paused = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const rename = fs.rename.bind(fs);
    const spy = vi
      .spyOn(fs, 'rename')
      .mockImplementation(async (source, destination) => {
        if (String(source) === first.path) {
          entered();
          await gate;
        }
        await rename(source, destination);
      });
    const competingProgress = vi.fn();
    const batch = service.moveMany([first.id, second.id]);

    try {
      await Promise.race([
        paused,
        batch.then(() => {
          throw new Error(
            'Batch completed before the controlled payload rename.',
          );
        }),
      ]);
      const before = await tree(directory);
      const ids = await fs.readdir(vault);
      expect(ids).toHaveLength(1);
      await expect(service.list()).rejects.toThrow(
        /Another Trash operation is still running/,
      );
      await expect(service.move(second.id, competingProgress)).rejects.toThrow(
        /Another Trash operation is still running/,
      );
      await expect(service.empty(ids, competingProgress)).rejects.toThrow(
        /Another Trash operation is still running/,
      );
      await expect(
        service.moveMany([second.id], competingProgress),
      ).rejects.toThrow(/Another Trash operation is still running/);
      expect(competingProgress).not.toHaveBeenCalled();
      expect(await tree(directory)).toEqual(before);
      expect(
        spy.mock.calls.filter(([source]) => String(source) === first.path),
      ).toHaveLength(1);
      expect(
        spy.mock.calls.filter(([source]) => String(source) === second.path),
      ).toHaveLength(0);
      expect(service.getCandidate(first.id)).toEqual(first);
      expect(service.getCandidate(second.id)).toEqual(second);
    } finally {
      // Never leave an in-flight batch racing fixture cleanup if an assertion fails.
      release();
      await batch;
    }

    const result = await batch;
    expect(result.moved).toEqual([first, second]);
    expect(result.failures).toEqual([]);
    expect(result.refreshError).toBeNull();
    expect(result.summary!.entries).toHaveLength(2);
    expect(await service.list()).toEqual(result.summary);
  });

  it.each(invalidInputs)(
    'rejects $name before any filesystem mutation',
    async ({ value }) => {
      const plugin = await bundle('Untouched');
      await service.registerInventory([plugin]);
      const original = await tree(root.path);
      const mkdir = vi.spyOn(fs, 'mkdir');
      const rename = vi.spyOn(fs, 'rename');
      const open = vi.spyOn(fs, 'open');
      const progress = vi.fn();

      await expect(
        service.moveMany(value(plugin.id) as string[], progress),
      ).rejects.toThrow(/Select between 1 and 1000 valid plugin identifiers/);

      expect(mkdir).not.toHaveBeenCalled();
      expect(rename).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
      expect(progress).not.toHaveBeenCalled();
      expect(await tree(root.path)).toEqual(original);
      expect(service.getCandidate(plugin.id)).toEqual(plugin);
      await expectMissing(vault);
    },
  );
});
