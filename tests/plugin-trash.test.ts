import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScanRoot } from '../src/main/inventory/scanner';
import { PluginTrash } from '../src/main/trash/plugin-trash';
import type { PluginInstallation } from '../src/shared/plugin';
import type { TrashProgress, TrashSummary } from '../src/shared/trash';

interface Journal {
  version: number;
  id: string;
  plugin: PluginInstallation;
  identity: { dev: number; ino: number };
  trashedAt: string;
  state: string;
  reservation?: { dev: number; ino: number };
}

interface TreeNode {
  kind: 'directory' | 'file' | 'symlink';
  mode: number;
  dev: number;
  ino: number;
  bytes?: Buffer;
  target?: string;
}

// lstat and readlink deliberately do not follow links outside a fixture tree.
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

describe('PluginTrash with isolated filesystem fixtures', () => {
  let directory: string;
  let root: ScanRoot;
  let roots: ScanRoot[];
  let vault: string;
  let service: PluginTrash;

  beforeEach(async () => {
    // macOS tmpdir can be /var/... while realpath is /private/var/....
    directory = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-trash-test-')),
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
  });

  afterEach(async () => {
    // Restore before cleanup so fault injection never intercepts fixture removal.
    vi.restoreAllMocks();
    if (directory) await fs.rm(directory, { recursive: true, force: true });
  });

  async function bundle(name = 'Echo'): Promise<PluginInstallation> {
    const bundlePath = path.join(root.path, `${name}.component`);
    const resources = path.join(bundlePath, 'Contents', 'Resources');
    const presets = path.join(resources, 'Presets', 'Factory');
    const executable = path.join(bundlePath, 'Contents', 'MacOS', name);
    await fs.mkdir(presets, { recursive: true });
    await fs.mkdir(path.dirname(executable));
    await fs.mkdir(path.join(resources, 'Empty'));
    await fs.writeFile(
      path.join(bundlePath, 'payload-marker.bin'),
      Buffer.from([0, 1, 127, 128, 255]),
    );
    await fs.writeFile(executable, Buffer.from([0xca, 0xfe, 0, 0xff, 0x7f]));
    await fs.writeFile(
      path.join(presets, 'Hall.preset'),
      Buffer.from([255, 0, 42, 13, 10]),
    );
    await fs.writeFile(
      path.join(resources, '日本語.txt'),
      'Fixture resource\n',
    );
    await fs.writeFile(
      path.join(bundlePath, 'Contents', 'Info.plist'),
      '<plist>fixture only</plist>',
    );
    await fs.symlink(
      'Presets/Factory/Hall.preset',
      path.join(resources, 'Default.preset'),
    );
    await fs.chmod(bundlePath, 0o750);
    await fs.chmod(presets, 0o750);
    await fs.chmod(executable, 0o755);
    await fs.chmod(path.join(presets, 'Hall.preset'), 0o640);
    await fs.chmod(path.join(bundlePath, 'payload-marker.bin'), 0o600);
    return {
      id: `AU:${bundlePath}`,
      name,
      format: 'AU',
      scope: 'User',
      path: bundlePath,
      version: '1.2.3',
      vendor: 'Fixture Vendor',
      bundleIdentifier: `test.fixture.${name}`,
      architecture: 'Universal',
      apparentSizeBytes: 123,
      signed: null,
      confidence: 'high',
      state: 'installed',
    };
  }

  function entryDirectory(id: string): string {
    return path.join(vault, id);
  }

  function payloadPath(id: string): string {
    return path.join(entryDirectory(id), 'payload');
  }

  function journalPath(id: string): string {
    return path.join(entryDirectory(id), 'record.json');
  }

  async function journal(id: string): Promise<Journal> {
    return JSON.parse(await fs.readFile(journalPath(id), 'utf8')) as Journal;
  }

  function entryFor(summary: TrashSummary, plugin: PluginInstallation) {
    const entry = summary.entries.find((item) => item.plugin.id === plugin.id);
    expect(entry).toBeDefined();
    return entry!;
  }

  async function store(plugin: PluginInstallation) {
    await service.registerInventory([plugin]);
    return entryFor(await service.move(plugin.id), plugin);
  }

  it('moves an entire bundle without changing bytes, permissions, links, or inode identities', async () => {
    const plugin = await bundle();
    const original = await tree(plugin.path);
    await service.registerInventory([plugin]);
    const updates: TrashProgress[] = [];

    const result = await service.move(plugin.id, (update) =>
      updates.push(update),
    );
    const entry = entryFor(result, plugin);

    await expectMissing(plugin.path);
    expect(await tree(payloadPath(entry.id))).toEqual(original);
    expect(result.warnings).toEqual([]);
    expect(entry).toMatchObject({
      plugin,
      status: 'stored',
      canRestore: true,
      issue: null,
    });
    expect(await journal(entry.id)).toEqual({
      version: 1,
      id: entry.id,
      plugin,
      identity: { dev: original[''].dev, ino: original[''].ino },
      trashedAt: entry.trashedAt,
      state: 'stored',
    });
    expect(Number.isFinite(Date.parse(entry.trashedAt))).toBe(true);
    expect(() => service.getCandidate(plugin.id)).toThrow(/latest scan/);
    expect(updates).toEqual([
      { phase: 'preparing', completed: 0, total: 1, currentName: plugin.name },
      { phase: 'moving', completed: 0, total: 1, currentName: plugin.name },
      { phase: 'complete', completed: 1, total: 1, currentName: plugin.name },
    ]);
  });

  it('lists persisted entries in a new service without registering an inventory', async () => {
    const plugin = await bundle();
    const entry = await store(plugin);
    const before = await tree(payloadPath(entry.id));

    const reopened = new PluginTrash(vault, roots);
    expect(await reopened.list()).toEqual({ entries: [entry], warnings: [] });
    expect(await tree(payloadPath(entry.id))).toEqual(before);
    expect(() => reopened.getCandidate(plugin.id)).toThrow(/latest scan/);
  });

  it('restores the original path, full bytes, permissions, and root inode after reopening', async () => {
    const plugin = await bundle();
    const original = await tree(plugin.path);
    const entry = await store(plugin);
    const reopened = new PluginTrash(vault, roots);
    const updates: TrashProgress[] = [];

    const result = await reopened.restore(entry.id, (update) =>
      updates.push(update),
    );

    expect(result).toEqual({ plugin, summary: { entries: [], warnings: [] } });
    expect(await tree(plugin.path)).toEqual(original);
    expect((await fs.lstat(plugin.path)).ino).toBe(original[''].ino);
    expect((await fs.lstat(plugin.path)).mode & 0o777).toBe(0o750);
    await expectMissing(entryDirectory(entry.id));
    expect(reopened.getCandidate(plugin.id)).toEqual(plugin);
    expect(updates).toEqual([
      { phase: 'preparing', completed: 0, total: 1, currentName: plugin.name },
      { phase: 'restoring', completed: 0, total: 1, currentName: plugin.name },
      { phase: 'complete', completed: 1, total: 1, currentName: plugin.name },
    ]);
  });

  it('isolates registered candidates from caller mutations and replaces the previous inventory', async () => {
    const plugin = await bundle();
    const expected = structuredClone(plugin);
    await service.registerInventory([plugin]);
    plugin.path = path.join(directory, 'not-a-plugin');
    plugin.name = 'Changed by caller';
    const candidate = service.getCandidate(expected.id);
    expect(candidate).toEqual(expected);
    candidate.path = plugin.path;
    candidate.name = 'Changed candidate';
    expect(service.getCandidate(expected.id)).toEqual(expected);

    await service.registerInventory([]);
    expect(() => service.getCandidate(expected.id)).toThrow(/latest scan/);
    await expect(service.move(expected.id)).rejects.toThrow(
      /Scan this plugin again/,
    );
    expect(
      await fs.readFile(path.join(expected.path, 'payload-marker.bin')),
    ).toEqual(Buffer.from([0, 1, 127, 128, 255]));
  });

  it.each([
    'mismatched id',
    'traversal path',
    'nested bundle',
    'outside root',
    'wrong scope',
    'wrong format',
    'unsupported extension',
  ])('does not register an unsafe candidate: %s', async (kind) => {
    const plugin = await bundle();
    const original = await tree(plugin.path);
    const invalid = { ...plugin };
    if (kind === 'traversal path')
      invalid.path = `${root.path}/nested/../Echo.component`;
    if (kind === 'nested bundle')
      invalid.path = path.join(root.path, 'nested', 'Echo.component');
    if (kind === 'outside root')
      invalid.path = path.join(directory, 'Echo.component');
    if (kind === 'wrong scope') invalid.scope = 'System';
    if (kind === 'wrong format') invalid.format = 'VST3';
    if (kind === 'unsupported extension')
      invalid.path = path.join(root.path, 'Echo.txt');
    invalid.id =
      kind === 'mismatched id'
        ? 'not-format:path'
        : `${invalid.format}:${invalid.path}`;

    await service.registerInventory([invalid]);

    expect(() => service.getCandidate(invalid.id)).toThrow(/latest scan/);
    await expect(service.move(invalid.id)).rejects.toThrow(
      /Scan this plugin again/,
    );
    expect(await tree(plugin.path)).toEqual(original);
    await expectMissing(vault);
  });

  it.each(['empty directory', 'nonempty directory', 'file', 'symlink'])(
    'never overwrites a conflicting original location that is a %s',
    async (kind) => {
      const plugin = await bundle();
      const entry = await store(plugin);
      const stored = await tree(payloadPath(entry.id));
      const outside = path.join(directory, 'conflict-target');
      await fs.mkdir(outside);
      await fs.writeFile(path.join(outside, 'keep.txt'), 'Unrelated target');
      const outsideBefore = await tree(outside);
      if (kind === 'file') await fs.writeFile(plugin.path, 'Conflicting file');
      else if (kind === 'symlink') await fs.symlink(outside, plugin.path);
      else {
        await fs.mkdir(plugin.path);
        if (kind === 'nonempty directory')
          await fs.writeFile(path.join(plugin.path, 'keep.txt'), 'Keep');
      }
      const conflictBefore = await tree(plugin.path);
      const updates: TrashProgress[] = [];

      await expect(
        service.restore(entry.id, (update) => updates.push(update)),
      ).rejects.toThrow(/already occupied.*Nothing was overwritten/);

      expect(await tree(plugin.path)).toEqual(conflictBefore);
      expect(await tree(outside)).toEqual(outsideBefore);
      expect(await tree(payloadPath(entry.id))).toEqual(stored);
      expect((await journal(entry.id)).state).toBe('stored');
      expect((await service.list()).entries).toEqual([entry]);
      expect(updates.some((update) => update.phase === 'complete')).toBe(false);
    },
  );

  it.each([
    'unknown UUID',
    'traversal',
    'absolute path',
    'plugin id',
    'invalid UUID',
  ])(
    'refuses a %s as a Trash identifier without changing unrelated fixtures',
    async (kind) => {
      const plugin = await bundle();
      await service.registerInventory([plugin]);
      const outside = path.join(directory, 'outside');
      await fs.mkdir(outside);
      await fs.writeFile(path.join(outside, 'keep.txt'), 'Do not delete');
      const original = await tree(plugin.path);
      const outsideBefore = await tree(outside);
      const id = {
        'unknown UUID': randomUUID(),
        traversal: '../outside',
        'absolute path': outside,
        'plugin id': plugin.id,
        'invalid UUID': 'not-a-trash-id',
      }[kind]!;

      if (kind === 'plugin id') {
        expect(service.getCandidate(id)).toEqual(plugin);
      } else {
        expect(() => service.getCandidate(id)).toThrow(/latest scan/);
        await expect(service.move(id)).rejects.toThrow(
          /Scan this plugin again/,
        );
      }
      if (kind === 'unknown UUID') {
        await expect(service.restore(id)).rejects.toMatchObject({
          code: 'ENOENT',
        });
      } else {
        await expect(service.restore(id)).rejects.toThrow(
          /Invalid Trash item identifier/,
        );
      }
      // empty reports per-item refusal as a warning rather than rejecting the batch.
      const result = await service.empty([id]);
      expect(result.entries).toEqual([]);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toContain(`Item ${id}:`);
      expect(await tree(plugin.path)).toEqual(original);
      expect(await tree(outside)).toEqual(outsideBefore);
      expect(await fs.readdir(vault)).toEqual([]);
    },
  );

  it('preserves unknown entries even when explicitly selected for emptying', async () => {
    await service.list();
    const outside = path.join(directory, 'outside');
    await fs.mkdir(outside);
    await fs.writeFile(
      path.join(outside, 'keep.txt'),
      'Do not follow entry links',
    );
    const unknownId = randomUUID();
    const linkId = randomUUID();
    await fs.mkdir(entryDirectory(unknownId));
    await fs.writeFile(
      path.join(entryDirectory(unknownId), 'keep.txt'),
      'No journal',
    );
    await fs.symlink(outside, entryDirectory(linkId));
    await fs.writeFile(path.join(vault, 'unknown.txt'), 'Not a Trash entry');
    const before = await tree(vault);
    const outsideBefore = await tree(outside);

    const result = await service.empty([unknownId, linkId, 'unknown.txt']);

    expect(result.entries).toEqual([]);
    expect(result.warnings).toHaveLength(6);
    for (const id of [unknownId, linkId, 'unknown.txt']) {
      expect(
        result.warnings.some((warning) => warning.startsWith(`Item ${id}:`)),
      ).toBe(true);
    }
    expect(await tree(vault)).toEqual(before);
    expect(await tree(outside)).toEqual(outsideBefore);
  });

  it('rejects a directory replaced since registration without relying on inode reuse', async () => {
    const plugin = await bundle();
    await service.registerInventory([plugin]);
    const aside = path.join(directory, 'original-bundle');
    await fs.rename(plugin.path, aside);
    await fs.mkdir(plugin.path);
    await fs.writeFile(
      path.join(plugin.path, 'replacement.txt'),
      'Not the scanned bundle',
    );
    const original = await tree(aside);
    const replacement = await tree(plugin.path);
    expect(replacement[''].ino).not.toBe(original[''].ino);

    await expect(service.move(plugin.id)).rejects.toThrow(
      /changed since the scan/,
    );

    expect(await tree(aside)).toEqual(original);
    expect(await tree(plugin.path)).toEqual(replacement);
    await expectMissing(vault);
  });

  it.each(['before registration', 'after registration'])(
    'rejects a symlink source introduced %s',
    async (timing) => {
      const plugin = await bundle();
      if (timing === 'after registration')
        await service.registerInventory([plugin]);
      const aside = path.join(directory, 'original-bundle');
      await fs.rename(plugin.path, aside);
      await fs.symlink(aside, plugin.path);
      const original = await tree(aside);
      const link = await tree(plugin.path);
      if (timing === 'before registration') {
        await service.registerInventory([plugin]);
        expect(() => service.getCandidate(plugin.id)).toThrow(/latest scan/);
      }

      await expect(service.move(plugin.id)).rejects.toThrow(
        timing === 'before registration'
          ? /Scan this plugin again/
          : /changed since the scan/,
      );

      expect(await tree(aside)).toEqual(original);
      expect(await tree(plugin.path)).toEqual(link);
      await expectMissing(vault);
    },
  );

  it.each(['before registration', 'after registration', 'before restore'])(
    'rejects a symlink scan root introduced %s',
    async (timing) => {
      const plugin = await bundle();
      let entryId: string | undefined;
      if (timing === 'after registration')
        await service.registerInventory([plugin]);
      if (timing === 'before restore') entryId = (await store(plugin)).id;
      const aside = path.join(directory, 'original-root');
      await fs.rename(root.path, aside);
      await fs.symlink(aside, root.path);
      const originalRoot = await tree(aside);
      const stored = entryId ? await tree(payloadPath(entryId)) : undefined;

      if (timing === 'before registration') {
        await service.registerInventory([plugin]);
        expect(() => service.getCandidate(plugin.id)).toThrow(/latest scan/);
        await expect(service.move(plugin.id)).rejects.toThrow(
          /Scan this plugin again/,
        );
      } else if (entryId) {
        await expect(service.restore(entryId)).rejects.toThrow(/symbolic link/);
        expect(await tree(payloadPath(entryId))).toEqual(stored);
        expect((await journal(entryId)).state).toBe('stored');
      } else {
        await expect(service.move(plugin.id)).rejects.toThrow(/symbolic link/);
      }
      expect(await tree(aside)).toEqual(originalRoot);
      expect((await fs.lstat(root.path)).isSymbolicLink()).toBe(true);
    },
  );

  it.each(['vault', 'vault parent'])(
    'rejects a symlink %s for every operation',
    async (kind) => {
      const plugin = await bundle();
      const original = await tree(plugin.path);
      const target = path.join(directory, 'unrelated-data');
      await fs.mkdir(target);
      await fs.writeFile(path.join(target, 'keep.txt'), 'Preserve target');
      if (kind === 'vault') await fs.symlink(target, vault);
      else {
        const parent = path.join(directory, 'linked-parent');
        await fs.symlink(target, parent);
        vault = path.join(parent, 'Trash');
      }
      const outsideBefore = await tree(target);
      service = new PluginTrash(vault, roots);
      await service.registerInventory([plugin]);
      const id = randomUUID();

      await expect(service.list()).rejects.toThrow(/symbolic link/);
      await expect(service.move(plugin.id)).rejects.toThrow(/symbolic link/);
      await expect(service.restore(id)).rejects.toThrow(/symbolic link/);
      await expect(service.empty([id])).rejects.toThrow(/symbolic link/);

      expect(await tree(plugin.path)).toEqual(original);
      expect(await tree(target)).toEqual(outsideBefore);
    },
  );

  it.each(['directory', 'file', 'symlink'])(
    'refuses to empty a payload replaced by an unrelated %s',
    async (kind) => {
      const plugin = await bundle();
      const entry = await store(plugin);
      const aside = path.join(directory, 'original-payload');
      await fs.rename(payloadPath(entry.id), aside);
      const outside = path.join(directory, 'unrelated-payload');
      await fs.mkdir(outside);
      await fs.writeFile(
        path.join(outside, 'keep.txt'),
        'Never follow this target',
      );
      if (kind === 'symlink') await fs.symlink(outside, payloadPath(entry.id));
      else if (kind === 'file')
        await fs.writeFile(payloadPath(entry.id), 'Replacement file');
      else {
        await fs.mkdir(payloadPath(entry.id));
        await fs.writeFile(
          path.join(payloadPath(entry.id), 'keep.txt'),
          'Replacement directory',
        );
      }
      const original = await tree(aside);
      const outsideBefore = await tree(outside);
      const entryBefore = await tree(entryDirectory(entry.id));

      const listed = await service.list();
      expect(listed.entries).toEqual([]);
      expect(listed.warnings).toHaveLength(1);
      await expect(service.restore(entry.id)).rejects.toThrow(
        /Stored bundle has changed/,
      );
      const result = await service.empty([entry.id]);

      expect(result.entries).toEqual([]);
      expect(
        result.warnings.some((warning) =>
          warning.includes('Stored bundle has changed'),
        ),
      ).toBe(true);
      expect(await tree(entryDirectory(entry.id))).toEqual(entryBefore);
      expect(await tree(aside)).toEqual(original);
      expect(await tree(outside)).toEqual(outsideBefore);
      await expectMissing(plugin.path);
    },
  );

  it('empties only selected verified payloads, retaining unknown files, entry links, and other bundles', async () => {
    const first = await bundle('Echo');
    const second = await bundle('Room');
    await service.registerInventory([first, second]);
    const selected = entryFor(await service.move(first.id), first);
    const unselected = entryFor(await service.move(second.id), second);
    const unselectedBefore = await tree(entryDirectory(unselected.id));
    const outside = path.join(directory, 'outside');
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, 'keep.txt'), 'Outside the vault');
    const outsideBefore = await tree(outside);
    const unknownFile = path.join(vault, 'unknown.txt');
    await fs.writeFile(unknownFile, 'Unknown top-level file');
    const unknownDirectory = path.join(vault, randomUUID());
    await fs.mkdir(unknownDirectory);
    await fs.writeFile(path.join(unknownDirectory, 'keep.txt'), 'No journal');
    const unknownBefore = await tree(unknownDirectory);
    const entryLink = path.join(vault, randomUUID());
    await fs.symlink(outside, entryLink);
    const extra = path.join(entryDirectory(selected.id), 'keep.txt');
    await fs.writeFile(extra, 'Unknown file inside a verified entry');
    const updates: TrashProgress[] = [];

    const result = await service.empty([selected.id, selected.id], (update) =>
      updates.push(update),
    );

    expect(result.entries).toEqual([unselected]);
    expect(result.warnings).toHaveLength(4);
    expect(result.warnings.every((warning) => /preserved/.test(warning))).toBe(
      true,
    );
    await expectMissing(payloadPath(selected.id));
    await expectMissing(journalPath(selected.id));
    expect(await fs.readFile(extra, 'utf8')).toBe(
      'Unknown file inside a verified entry',
    );
    expect(await fs.readFile(unknownFile, 'utf8')).toBe(
      'Unknown top-level file',
    );
    expect(await tree(unknownDirectory)).toEqual(unknownBefore);
    expect(await fs.readlink(entryLink)).toBe(outside);
    expect(await tree(outside)).toEqual(outsideBefore);
    expect(await tree(entryDirectory(unselected.id))).toEqual(unselectedBefore);
    expect(updates).toEqual([
      { phase: 'deleting', completed: 0, total: 1, currentName: first.name },
      { phase: 'deleting', completed: 1, total: 1, currentName: null },
      { phase: 'complete', completed: 1, total: 1, currentName: null },
    ]);
  });

  it('reports real completed deletion counts, deduplicates ids, and emits a final update', async () => {
    const first = await bundle('Echo');
    const second = await bundle('Room');
    await service.registerInventory([first, second]);
    const firstEntry = entryFor(await service.move(first.id), first);
    const secondEntry = entryFor(await service.move(second.id), second);
    const payloads = [payloadPath(firstEntry.id), payloadPath(secondEntry.id)];
    const observed: { update: TrashProgress; removed: number }[] = [];

    const result = await service.empty(
      [firstEntry.id, secondEntry.id, firstEntry.id],
      (update) => {
        observed.push({
          update,
          removed: payloads.filter((file) => !existsSync(file)).length,
        });
      },
    );

    expect(result).toEqual({ entries: [], warnings: [] });
    expect(observed.map(({ update }) => update)).toEqual([
      { phase: 'deleting', completed: 0, total: 2, currentName: first.name },
      { phase: 'deleting', completed: 1, total: 2, currentName: null },
      { phase: 'deleting', completed: 1, total: 2, currentName: second.name },
      { phase: 'deleting', completed: 2, total: 2, currentName: null },
      { phase: 'complete', completed: 2, total: 2, currentName: null },
    ]);
    expect(
      observed.every(({ update, removed }) => update.completed === removed),
    ).toBe(true);
    expect(await fs.readdir(vault)).toEqual([]);
  });

  it('completes an empty batch with zero actual work', async () => {
    const updates: TrashProgress[] = [];
    expect(await service.empty([], (update) => updates.push(update))).toEqual({
      entries: [],
      warnings: [],
    });
    expect(updates).toEqual([
      { phase: 'complete', completed: 0, total: 0, currentName: null },
    ]);
  });

  it.each([
    'invalid JSON',
    'wrong version',
    'mismatched id',
    'invalid identity',
    'invalid date',
    'invalid state',
    'outside-root plugin',
    'oversized journal',
    'symlink journal',
  ])('preserves an unverifiable entry and warns for %s', async (kind) => {
    const plugin = await bundle();
    const entry = await store(plugin);
    const record = await journal(entry.id);
    const outsideJournal = path.join(directory, 'outside-journal.json');
    await fs.writeFile(outsideJournal, JSON.stringify(record));
    if (kind === 'wrong version') record.version = 2;
    if (kind === 'mismatched id') record.id = randomUUID();
    if (kind === 'invalid identity') record.identity.ino = 1.5;
    if (kind === 'invalid date') record.trashedAt = 'not-a-date';
    if (kind === 'invalid state') record.state = 'unknown';
    if (kind === 'outside-root plugin') {
      record.plugin.path = path.join(directory, 'Outside.component');
      record.plugin.id = `AU:${record.plugin.path}`;
    }
    if (kind === 'symlink journal') {
      await fs.unlink(journalPath(entry.id));
      await fs.symlink(outsideJournal, journalPath(entry.id));
    } else {
      const bytes =
        kind === 'invalid JSON'
          ? '{broken'
          : kind === 'oversized journal'
            ? ' '.repeat(256 * 1024 + 1)
            : JSON.stringify(record);
      await fs.writeFile(journalPath(entry.id), bytes);
    }
    const before = await tree(entryDirectory(entry.id));
    const outsideBefore = await tree(outsideJournal);

    const listed = await service.list();
    expect(listed.entries).toEqual([]);
    expect(listed.warnings).toEqual([
      `Trash item ${entry.id} could not be verified and was preserved. No files in this item will be deleted.`,
    ]);
    await expect(service.restore(entry.id)).rejects.toThrow();
    const result = await service.empty([entry.id]);

    expect(result.entries).toEqual([]);
    expect(result.warnings).toHaveLength(2);
    expect(result.warnings).toContain(listed.warnings[0]);
    expect(
      result.warnings.some((warning) =>
        warning.startsWith(`Item ${entry.id}:`),
      ),
    ).toBe(true);
    expect(await tree(entryDirectory(entry.id))).toEqual(before);
    expect(await tree(outsideJournal)).toEqual(outsideBefore);
    await expectMissing(plugin.path);
  });

  it.each([
    [
      'EXDEV',
      /different volumes.*not moved.*cross-volume copying is not supported/,
    ],
    ['EACCES', /macOS denied access.*No administrator escalation/],
  ] as const)(
    'keeps the original intact when the bundle rename fails with %s',
    async (code, message) => {
      const plugin = await bundle();
      const original = await tree(plugin.path);
      await service.registerInventory([plugin]);
      const rename = fs.rename.bind(fs);
      const spy = vi
        .spyOn(fs, 'rename')
        .mockImplementation(async (source, destination) => {
          if (String(source) === plugin.path) throw filesystemError(code);
          await rename(source, destination);
        });
      const updates: TrashProgress[] = [];

      await expect(
        service.move(plugin.id, (update) => updates.push(update)),
      ).rejects.toThrow(message);

      expect(await tree(plugin.path)).toEqual(original);
      expect(service.getCandidate(plugin.id)).toEqual(plugin);
      const ids = await fs.readdir(vault);
      expect(ids).toHaveLength(1);
      const id = ids[0];
      expect((await journal(id)).state).toBe('moving');
      await expectMissing(payloadPath(id));
      expect(spy).toHaveBeenCalledWith(plugin.path, payloadPath(id));
      expect(updates.map((update) => update.phase)).toEqual([
        'preparing',
        'moving',
      ]);
      expect(updates.every((update) => update.completed === 0)).toBe(true);
      spy.mockRestore();

      expect(await new PluginTrash(vault, roots).list()).toEqual({
        entries: [],
        warnings: [],
      });
      expect(await fs.readdir(vault)).toEqual([]);
      expect(await tree(plugin.path)).toEqual(original);
    },
  );

  it('recovers a moved payload whose final journal update failed and remains in moving state', async () => {
    const plugin = await bundle();
    const original = await tree(plugin.path);
    await service.registerInventory([plugin]);
    const rename = fs.rename.bind(fs);
    const spy = vi
      .spyOn(fs, 'rename')
      .mockImplementation(async (source, destination) => {
        if (path.basename(String(destination)) === 'record.json') {
          const pending = JSON.parse(
            await fs.readFile(source, 'utf8'),
          ) as Journal;
          if (pending.state === 'stored') throw filesystemError('EIO');
        }
        await rename(source, destination);
      });

    const result = await service.move(plugin.id);
    const entry = entryFor(result, plugin);

    expect(entry).toMatchObject({
      status: 'stored',
      canRestore: true,
      issue: null,
    });
    expect((await journal(entry.id)).state).toBe('moving');
    expect(await tree(payloadPath(entry.id))).toEqual(original);
    await expectMissing(plugin.path);
    expect(() => service.getCandidate(plugin.id)).toThrow(/latest scan/);
    spy.mockRestore();

    const reopened = new PluginTrash(vault, roots);
    expect((await reopened.list()).entries).toEqual([entry]);
    expect((await journal(entry.id)).state).toBe('moving');
    await reopened.restore(entry.id);
    expect(await tree(plugin.path)).toEqual(original);
    await expectMissing(journalPath(entry.id));
    await expectMissing(payloadPath(entry.id));
  });

  it('reconciles an interrupted restore with the payload at its origin and the journal left behind', async () => {
    const plugin = await bundle();
    const original = await tree(plugin.path);
    const entry = await store(plugin);
    const unlink = fs.unlink.bind(fs);
    const spy = vi.spyOn(fs, 'unlink').mockImplementation(async (file) => {
      if (String(file) === journalPath(entry.id))
        throw filesystemError('EACCES');
      await unlink(file);
    });

    const result = await service.restore(entry.id);

    expect(result.plugin).toEqual(plugin);
    expect(result.summary.entries).toEqual([]);
    expect(result.summary.warnings).toHaveLength(1);
    expect(result.summary.warnings[0]).toContain(
      'could not be verified and was preserved',
    );
    expect(await tree(plugin.path)).toEqual(original);
    await expectMissing(payloadPath(entry.id));
    expect(await journal(entry.id)).toMatchObject({
      state: 'restoring',
      identity: { dev: original[''].dev, ino: original[''].ino },
      reservation: { dev: expect.any(Number), ino: expect.any(Number) },
    });
    spy.mockRestore();

    expect(await new PluginTrash(vault, roots).list()).toEqual({
      entries: [],
      warnings: [],
    });
    await expectMissing(entryDirectory(entry.id));
    expect(await tree(plugin.path)).toEqual(original);
  });

  it.each(['EXDEV', 'EACCES'])(
    'retains the payload and removes only its own reservation on restore rename %s',
    async (code) => {
      const plugin = await bundle();
      const entry = await store(plugin);
      const original = await tree(payloadPath(entry.id));
      const rename = fs.rename.bind(fs);
      const spy = vi
        .spyOn(fs, 'rename')
        .mockImplementation(async (source, destination) => {
          if (String(source) === payloadPath(entry.id))
            throw filesystemError(code);
          await rename(source, destination);
        });
      const updates: TrashProgress[] = [];

      await expect(
        service.restore(entry.id, (update) => updates.push(update)),
      ).rejects.toThrow(
        code === 'EXDEV' ? /different volumes/ : /macOS denied access/,
      );

      await expectMissing(plugin.path);
      expect(await tree(payloadPath(entry.id))).toEqual(original);
      expect((await journal(entry.id)).state).toBe('restoring');
      expect(updates.map((update) => update.phase)).toEqual([
        'preparing',
        'restoring',
      ]);
      expect(updates.every((update) => update.completed === 0)).toBe(true);
      spy.mockRestore();

      const reopened = new PluginTrash(vault, roots);
      expect((await reopened.list()).entries[0]).toMatchObject({
        id: entry.id,
        canRestore: true,
      });
      await reopened.restore(entry.id);
      expect(await tree(plugin.path)).toEqual(original);
    },
  );

  it('persists partial deletion as deleting, refuses restoration, and permits retry cleanup', async () => {
    const plugin = await bundle();
    const entry = await store(plugin);
    const payload = payloadPath(entry.id);
    const original = await tree(payload);
    const unknown = path.join(entryDirectory(entry.id), 'keep.txt');
    await fs.writeFile(unknown, 'Not part of the payload');
    const rm = fs.rm.bind(fs);
    const spy = vi.spyOn(fs, 'rm').mockImplementation(async (file, options) => {
      if (String(file) === payload) {
        await rm(path.join(payload, 'payload-marker.bin'));
        throw filesystemError('EACCES');
      }
      await rm(file, options);
    });

    const result = await service.empty([entry.id]);

    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]).toMatchObject({
      id: entry.id,
      status: 'deleting',
      canRestore: false,
      issue:
        'Cleanup was interrupted. Restoration is unavailable; retry Empty Trash.',
    });
    expect(
      result.warnings.some((warning) =>
        warning.includes('macOS denied access'),
      ),
    ).toBe(true);
    expect((await journal(entry.id)).state).toBe('deleting');
    delete original['payload-marker.bin'];
    expect(await tree(payload)).toEqual(original);
    await expectMissing(plugin.path);
    const partiallyDeleted = await tree(entryDirectory(entry.id));
    const reopened = new PluginTrash(vault, roots);
    await expect(reopened.restore(entry.id)).rejects.toThrow(
      /Cleanup has already started.*cannot be restored/,
    );
    expect(await tree(entryDirectory(entry.id))).toEqual(partiallyDeleted);
    spy.mockRestore();

    const updates: TrashProgress[] = [];
    const retried = await reopened.empty([entry.id], (update) =>
      updates.push(update),
    );
    expect(retried.entries).toEqual([]);
    await expectMissing(payload);
    await expectMissing(journalPath(entry.id));
    await expectMissing(plugin.path);
    expect(await fs.readFile(unknown, 'utf8')).toBe('Not part of the payload');
    expect(retried.warnings).toHaveLength(1);
    expect(retried.warnings[0]).toContain('preserved');
    expect(updates.at(-1)).toEqual({
      phase: 'complete',
      completed: 1,
      total: 1,
      currentName: null,
    });
  });
});
