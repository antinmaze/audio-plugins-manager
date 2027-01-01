import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PluginTrash } from '../src/main/trash/plugin-trash';
import type { PrivilegedOperations } from '../src/main/trash/privileged-operations';
import type { PluginInstallation } from '../src/shared/plugin';

describe('administrator fallback with temporary plugin bundles only', () => {
  let directory: string;
  let root: string;
  let vault: string;
  let service: PluginTrash;
  const rename = fs.rename.bind(fs);
  const mkdir = fs.mkdir.bind(fs);
  const rm = fs.rm.bind(fs);
  let perform: ReturnType<typeof vi.fn<PrivilegedOperations['perform']>>;
  const denied = () =>
    Object.assign(new Error('Fixture permission denied'), { code: 'EACCES' });

  async function bundle(name: string): Promise<PluginInstallation> {
    const file = path.join(root, `${name}.vst3`);
    await mkdir(path.join(file, 'Contents'), { recursive: true });
    await fs.writeFile(path.join(file, 'Contents', 'fixture.txt'), 'preserved');
    return {
      id: `VST3:${file}`,
      name,
      path: file,
      format: 'VST3',
      scope: 'System',
      architecture: 'Universal',
      version: null,
      vendor: null,
      bundleIdentifier: null,
      apparentSizeBytes: 10,
      signed: null,
      confidence: 'high',
      state: 'installed',
    };
  }

  beforeEach(async () => {
    directory = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'privileged-trash-')),
    );
    root = path.join(directory, 'plugins');
    vault = path.join(directory, 'vault');
    await mkdir(root);
    perform = vi.fn<PrivilegedOperations['perform']>(async (request) => {
      const payload = path.join(vault, request.entryId, 'payload');
      if (request.action === 'move')
        await rename(path.join(root, request.bundleName), payload);
      else if (request.action === 'restore')
        await rename(payload, path.join(root, request.bundleName));
      else await rm(payload, { recursive: true });
    });
    service = new PluginTrash(
      vault,
      [{ path: root, format: 'VST3', scope: 'System', extensions: ['.vst3'] }],
      { perform },
    );
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(directory, { recursive: true, force: true });
  });

  it('tries ordinary permissions first, then authorizes only the verified rename and preserves identity', async () => {
    const plugin = await bundle('Écho');
    await service.registerInventory([plugin]);
    const original = await fs.lstat(plugin.path);
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (from === plugin.path) throw denied();
      return rename(from, to);
    });
    const progress = vi.fn();
    const result = await service.move(plugin.id, progress);
    expect(perform).toHaveBeenCalledTimes(1);
    const request = perform.mock.calls[0][0];
    expect(request).toMatchObject({
      version: 1,
      action: 'move',
      format: 'VST3',
      scope: 'System',
      bundleName: 'Écho.vst3',
      identity: { dev: original.dev, ino: original.ino },
    });
    expect(request).not.toHaveProperty('path');
    expect(request).not.toHaveProperty('command');
    expect(progress).toHaveBeenCalledWith(
      expect.objectContaining({ phase: 'authorizing' }),
    );
    expect(result.entries).toHaveLength(1);
    expect(
      (await fs.lstat(path.join(vault, result.entries[0].id, 'payload'))).ino,
    ).toBe(original.ino);
    expect(
      JSON.parse(
        await fs.readFile(
          path.join(vault, result.entries[0].id, 'record.json'),
          'utf8',
        ),
      ).state,
    ).toBe('stored');
  });

  it('does not request admin when ordinary movement succeeds', async () => {
    const plugin = await bundle('Normal');
    await service.registerInventory([plugin]);
    await service.move(plugin.id);
    expect(perform).not.toHaveBeenCalled();
  });

  it('groups three protected plugin moves into one administrator request', async () => {
    const plugins = await Promise.all(['One', 'Two', 'Three'].map(bundle));
    const performBatch = vi.fn<
      NonNullable<PrivilegedOperations['performBatch']>
    >(async (requests) => {
      for (const request of requests)
        await rename(
          path.join(root, request.bundleName),
          path.join(vault, request.entryId, 'payload'),
        );
      return requests.map((request) => ({
        entryId: request.entryId,
        action: request.action,
        ok: true,
      }));
    });
    const batchService = new PluginTrash(
      vault,
      [{ path: root, format: 'VST3', scope: 'System', extensions: ['.vst3'] }],
      { perform, performBatch },
    );
    await batchService.registerInventory(plugins);
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (plugins.some((plugin) => from === plugin.path)) throw denied();
      return rename(from, to);
    });
    const result = await batchService.moveMany(
      plugins.map((plugin) => plugin.id),
    );
    expect(result.moved.map((plugin) => plugin.id)).toEqual(
      plugins.map((plugin) => plugin.id),
    );
    expect(result.failures).toEqual([]);
    expect(performBatch).toHaveBeenCalledTimes(1);
    expect(performBatch.mock.calls[0][0]).toHaveLength(3);
    expect(perform).not.toHaveBeenCalled();
  });

  it('keeps ordinary successes and makes no second request when grouped authorization is cancelled', async () => {
    const plugins = await Promise.all(
      ['Normal', 'ProtectedOne', 'ProtectedTwo'].map(bundle),
    );
    const performBatch = vi.fn<
      NonNullable<PrivilegedOperations['performBatch']>
    >(async () => {
      throw Object.assign(new Error('Administrator authorization cancelled.'), {
        code: 'AUTH_CANCELLED',
      });
    });
    const batchService = new PluginTrash(
      vault,
      [{ path: root, format: 'VST3', scope: 'System', extensions: ['.vst3'] }],
      { perform, performBatch },
    );
    await batchService.registerInventory(plugins);
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (plugins.slice(1).some((plugin) => from === plugin.path))
        throw denied();
      return rename(from, to);
    });
    const result = await batchService.moveMany(
      plugins.map((plugin) => plugin.id),
    );
    expect(result.moved.map((plugin) => plugin.id)).toEqual([plugins[0].id]);
    expect(result.failures.map((plugin) => plugin.id)).toEqual(
      plugins.slice(1).map((plugin) => plugin.id),
    );
    expect(
      result.failures.every((item) => item.error.includes('cancelled')),
    ).toBe(true);
    expect(performBatch).toHaveBeenCalledTimes(1);
    expect(perform).not.toHaveBeenCalled();
    for (const plugin of plugins.slice(1))
      expect((await fs.lstat(plugin.path)).isDirectory()).toBe(true);
  });

  it('preserves per-item results when a protected batch has one refusal', async () => {
    const plugins = await Promise.all(
      ['SuccessOne', 'Refused', 'SuccessTwo'].map(bundle),
    );
    const performBatch = vi.fn<
      NonNullable<PrivilegedOperations['performBatch']>
    >(async (requests) => {
      for (const [index, request] of requests.entries())
        if (index !== 1)
          await rename(
            path.join(root, request.bundleName),
            path.join(vault, request.entryId, 'payload'),
          );
      return requests.map((request, index) =>
        index === 1
          ? {
              entryId: request.entryId,
              action: request.action,
              ok: false,
              code: 'ESTALE',
              message: 'Stored identity changed',
            }
          : { entryId: request.entryId, action: request.action, ok: true },
      );
    });
    const batchService = new PluginTrash(
      vault,
      [{ path: root, format: 'VST3', scope: 'System', extensions: ['.vst3'] }],
      { perform, performBatch },
    );
    await batchService.registerInventory(plugins);
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (plugins.some((plugin) => from === plugin.path)) throw denied();
      return rename(from, to);
    });
    const result = await batchService.moveMany(
      plugins.map((plugin) => plugin.id),
    );
    expect(result.moved.map((plugin) => plugin.id)).toEqual([
      plugins[0].id,
      plugins[2].id,
    ]);
    expect(result.failures).toEqual([
      {
        id: plugins[1].id,
        name: plugins[1].name,
        error: 'Stored identity changed',
      },
    ]);
    expect(performBatch).toHaveBeenCalledTimes(1);
    expect(perform).not.toHaveBeenCalled();
  });

  it('reconciles partial committed moves after a lost batch acknowledgement without retry', async () => {
    const plugins = await Promise.all(
      ['BeforeLostReply', 'NotExecuted'].map(bundle),
    );
    const performBatch = vi.fn<
      NonNullable<PrivilegedOperations['performBatch']>
    >(async (requests) => {
      await rename(
        plugins[0].path,
        path.join(vault, requests[0].entryId, 'payload'),
      );
      throw Object.assign(
        new Error('Incomplete administrator batch acknowledgement.'),
        { code: 'AUTH_FAILED' },
      );
    });
    const batchService = new PluginTrash(
      vault,
      [{ path: root, format: 'VST3', scope: 'System', extensions: ['.vst3'] }],
      { perform, performBatch },
    );
    await batchService.registerInventory(plugins);
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (plugins.some((plugin) => from === plugin.path)) throw denied();
      return rename(from, to);
    });
    const result = await batchService.moveMany(
      plugins.map((plugin) => plugin.id),
    );
    expect(result.moved.map((plugin) => plugin.id)).toEqual([plugins[0].id]);
    expect(result.failures.map((item) => item.id)).toEqual([plugins[1].id]);
    expect(result.summary!.entries.map((item) => item.plugin.id)).toEqual([
      plugins[0].id,
    ]);
    expect(performBatch).toHaveBeenCalledTimes(1);
    expect(perform).not.toHaveBeenCalled();
  });

  it('blocks later ordinary mutations while a lost administrator connection may still be executing', async () => {
    const plugins = await Promise.all(
      ['Uncertain', 'LaterOrdinary'].map(bundle),
    );
    const performBatch = vi.fn<
      NonNullable<PrivilegedOperations['performBatch']>
    >(async () => {
      throw Object.assign(new Error('Lost OS transport'), {
        code: 'AUTH_FAILED',
        administratorUncertainUntil: Date.now() + 600000,
      });
    });
    const batchService = new PluginTrash(
      vault,
      [{ path: root, format: 'VST3', scope: 'System', extensions: ['.vst3'] }],
      { perform, performBatch },
    );
    await batchService.registerInventory(plugins);
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (from === plugins[0].path) throw denied();
      return rename(from, to);
    });
    const result = await batchService.moveMany([plugins[0].id]);
    expect(result.failures).toHaveLength(1);
    await expect(batchService.move(plugins[1].id)).rejects.toThrow('paused');
    expect((await fs.lstat(plugins[1].path)).isDirectory()).toBe(true);
    expect(performBatch).toHaveBeenCalledTimes(1);
    expect(perform).not.toHaveBeenCalled();
    const restarted = new PluginTrash(
      vault,
      [{ path: root, format: 'VST3', scope: 'System', extensions: ['.vst3'] }],
      { perform, performBatch },
    );
    await restarted.registerInventory(plugins);
    await expect(restarted.move(plugins[1].id)).rejects.toThrow('paused');
    expect(
      (await fs.lstat(path.join(directory, 'administrator-operation.json')))
        .mode & 0o777,
    ).toBe(0o600);
  });

  it('keeps a single-operation uncertainty lease across restart as well', async () => {
    const plugins = await Promise.all(
      ['LostSingle', 'AfterRestart'].map(bundle),
    );
    await service.registerInventory(plugins);
    perform.mockRejectedValueOnce(
      Object.assign(new Error('Lost OS connection'), {
        code: 'AUTH_FAILED',
        administratorUncertainUntil: Date.now() + 600000,
      }),
    );
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (from === plugins[0].path) throw denied();
      return rename(from, to);
    });
    await expect(service.move(plugins[0].id)).rejects.toThrow('Lost OS');
    const restarted = new PluginTrash(
      vault,
      [{ path: root, format: 'VST3', scope: 'System', extensions: ['.vst3'] }],
      { perform },
    );
    await restarted.registerInventory(plugins);
    await expect(restarted.move(plugins[1].id)).rejects.toThrow('paused');
    expect(perform).toHaveBeenCalledTimes(1);
  });

  it('groups protected payload deletions into one administrator request', async () => {
    const plugins = await Promise.all(['DeleteOne', 'DeleteTwo'].map(bundle));
    const performBatch = vi.fn<
      NonNullable<PrivilegedOperations['performBatch']>
    >(async (requests) => {
      for (const request of requests)
        await rm(path.join(vault, request.entryId, 'payload'), {
          recursive: true,
        });
      return requests.map((request) => ({
        entryId: request.entryId,
        action: request.action,
        ok: true,
      }));
    });
    const batchService = new PluginTrash(
      vault,
      [{ path: root, format: 'VST3', scope: 'System', extensions: ['.vst3'] }],
      { perform, performBatch },
    );
    await batchService.registerInventory(plugins);
    const entries = (
      await batchService.moveMany(plugins.map((plugin) => plugin.id))
    ).summary!.entries;
    const targets = entries.map((entry) =>
      path.join(vault, entry.id, 'payload'),
    );
    vi.spyOn(fs, 'rm').mockImplementation(async (file, options) => {
      if (targets.includes(String(file))) throw denied();
      return rm(file, options);
    });
    expect(
      (await batchService.empty(entries.map((entry) => entry.id))).entries,
    ).toEqual([]);
    expect(performBatch).toHaveBeenCalledTimes(1);
    expect(
      performBatch.mock.calls[0][0].map((request) => request.action),
    ).toEqual(['delete', 'delete']);
    expect(perform).not.toHaveBeenCalled();
  });

  it('retains every protected deleting payload after one cancelled cleanup authorization', async () => {
    const plugins = await Promise.all(['CleanupOne', 'CleanupTwo'].map(bundle));
    const performBatch = vi.fn<
      NonNullable<PrivilegedOperations['performBatch']>
    >(async () => {
      throw Object.assign(new Error('Administrator authorization cancelled.'), {
        code: 'AUTH_CANCELLED',
      });
    });
    const batchService = new PluginTrash(
      vault,
      [{ path: root, format: 'VST3', scope: 'System', extensions: ['.vst3'] }],
      { perform, performBatch },
    );
    await batchService.registerInventory(plugins);
    const entries = (
      await batchService.moveMany(plugins.map((plugin) => plugin.id))
    ).summary!.entries;
    const targets = entries.map((entry) =>
      path.join(vault, entry.id, 'payload'),
    );
    vi.spyOn(fs, 'rm').mockImplementation(async (file, options) => {
      if (targets.includes(String(file))) throw denied();
      return rm(file, options);
    });
    const result = await batchService.empty(entries.map((entry) => entry.id));
    expect(result.entries).toHaveLength(2);
    expect(
      result.entries.every(
        (entry) => entry.status === 'deleting' && !entry.canRestore,
      ),
    ).toBe(true);
    expect(result.warnings).toHaveLength(2);
    expect(performBatch).toHaveBeenCalledTimes(1);
    expect(perform).not.toHaveBeenCalled();
  });

  it('preserves a completed deletion and retains the remaining journal after a lost grouped reply', async () => {
    const plugins = await Promise.all(
      ['DeletedBeforeReply', 'RetainedAfterReply'].map(bundle),
    );
    const performBatch = vi.fn<
      NonNullable<PrivilegedOperations['performBatch']>
    >(async (requests) => {
      await rm(path.join(vault, requests[0].entryId, 'payload'), {
        recursive: true,
      });
      throw Object.assign(
        new Error('Incomplete administrator batch acknowledgement.'),
        { code: 'AUTH_FAILED' },
      );
    });
    const batchService = new PluginTrash(
      vault,
      [{ path: root, format: 'VST3', scope: 'System', extensions: ['.vst3'] }],
      { perform, performBatch },
    );
    await batchService.registerInventory(plugins);
    const entries = (
      await batchService.moveMany(plugins.map((plugin) => plugin.id))
    ).summary!.entries;
    const targets = entries.map((entry) =>
      path.join(vault, entry.id, 'payload'),
    );
    vi.spyOn(fs, 'rm').mockImplementation(async (file, options) => {
      if (targets.includes(String(file))) throw denied();
      return rm(file, options);
    });
    const result = await batchService.empty(entries.map((entry) => entry.id));
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]).toMatchObject({
      id: entries[1].id,
      status: 'deleting',
      canRestore: false,
    });
    expect(result.warnings).toHaveLength(1);
    expect(performBatch).toHaveBeenCalledTimes(1);
  });

  it('attempts one bounded protected cleanup batch and explicitly retains item 1001', async () => {
    const plugin = await bundle('RepeatedInstallation');
    await service.registerInventory([plugin]);
    const first = (await service.move(plugin.id)).entries[0];
    const template = JSON.parse(
      await fs.readFile(path.join(vault, first.id, 'record.json'), 'utf8'),
    );
    const ids = [first.id];
    for (let index = 1; index < 1001; index++) {
      const id = randomUUID(),
        entry = path.join(vault, id);
      await mkdir(entry, { mode: 0o700 });
      await mkdir(path.join(entry, 'payload'));
      const stat = await fs.lstat(path.join(entry, 'payload'));
      await fs.writeFile(
        path.join(entry, 'record.json'),
        JSON.stringify({
          ...template,
          id,
          identity: { dev: stat.dev, ino: stat.ino },
        }),
        { mode: 0o600 },
      );
      ids.push(id);
    }
    const performBatch = vi.fn<
      NonNullable<PrivilegedOperations['performBatch']>
    >(async (requests) =>
      requests.map((request) => ({
        entryId: request.entryId,
        action: request.action,
        ok: false,
        code: 'EPERM',
        message: 'Fixture refusal',
      })),
    );
    const batchService = new PluginTrash(
      vault,
      [{ path: root, format: 'VST3', scope: 'System', extensions: ['.vst3'] }],
      { perform, performBatch },
    );
    vi.spyOn(fs, 'rm').mockImplementation(async (file, options) => {
      if (
        String(file).startsWith(vault) &&
        path.basename(String(file)) === 'payload'
      )
        throw denied();
      return rm(file, options);
    });
    const result = await batchService.empty(ids);
    expect(result.entries).toHaveLength(1001);
    expect(result.warnings).toHaveLength(1001);
    expect(
      result.warnings.some(
        (warning) =>
          warning.includes(ids[1000]) && warning.includes('Not attempted'),
      ),
    ).toBe(true);
    expect(performBatch).toHaveBeenCalledTimes(1);
    expect(performBatch.mock.calls[0][0]).toHaveLength(1000);
    expect(perform).not.toHaveBeenCalled();
  }, 30000);

  it('recognizes a completed privileged rename if its final acknowledgement fails', async () => {
    const plugin = await bundle('CommittedBeforeReply');
    await service.registerInventory([plugin]);
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (from === plugin.path) throw denied();
      return rename(from, to);
    });
    perform.mockImplementationOnce(async (request) => {
      await rename(plugin.path, path.join(vault, request.entryId, 'payload'));
      throw Object.assign(new Error('Reply unavailable after rename'), {
        code: 'AUTH_FAILED',
      });
    });
    const result = await service.moveMany([plugin.id]);
    expect(result.moved.map((item) => item.id)).toEqual([plugin.id]);
    expect(result.failures).toEqual([]);
    expect(result.summary!.entries[0].plugin.id).toBe(plugin.id);
    expect(perform).toHaveBeenCalledTimes(1);
  });

  it('keeps already moved items and reports actual attempts if a later admin prompt is cancelled', async () => {
    const first = await bundle('AlreadyMoved');
    const second = await bundle('NeedsAuthorization');
    const third = await bundle('NotAttempted');
    await service.registerInventory([first, second, third]);
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (from === second.path) throw denied();
      return rename(from, to);
    });
    perform.mockRejectedValueOnce(
      Object.assign(new Error('Administrator authorization cancelled.'), {
        code: 'AUTH_CANCELLED',
      }),
    );
    const progress = vi.fn();
    const result = await service.moveMany(
      [first.id, second.id, third.id],
      progress,
    );
    expect(result.moved.map((plugin) => plugin.id)).toEqual([first.id]);
    expect(result.failures.map((plugin) => plugin.id)).toEqual([
      second.id,
      third.id,
    ]);
    expect(perform).toHaveBeenCalledTimes(1);
    expect(progress).toHaveBeenLastCalledWith({
      phase: 'complete',
      completed: 2,
      total: 3,
      currentName: null,
    });
    expect((await fs.lstat(third.path)).isDirectory()).toBe(true);
    expect(result.summary!.entries.map((entry) => entry.plugin.id)).toEqual([
      first.id,
    ]);
  });

  it.each(['EXDEV', 'EEXIST', 'EIO'])('never elevates for %s', async (code) => {
    const plugin = await bundle('NotAllowed');
    await service.registerInventory([plugin]);
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (from === plugin.path)
        throw Object.assign(new Error('Fixture failure'), { code });
      return rename(from, to);
    });
    await expect(service.move(plugin.id)).rejects.toThrow();
    expect(perform).not.toHaveBeenCalled();
    expect((await fs.lstat(plugin.path)).isDirectory()).toBe(true);
  });

  it('stops a batch after OS authentication cancellation without repeated prompts or mutations', async () => {
    const first = await bundle('First');
    const second = await bundle('Second');
    await service.registerInventory([first, second]);
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (from === first.path || from === second.path) throw denied();
      return rename(from, to);
    });
    perform.mockRejectedValueOnce(
      Object.assign(new Error('Administrator authorization cancelled.'), {
        code: 'AUTH_CANCELLED',
      }),
    );
    const result = await service.moveMany([first.id, second.id]);
    expect(result.moved).toEqual([]);
    expect(result.failures).toHaveLength(2);
    expect(perform).toHaveBeenCalledTimes(1);
    expect((await fs.lstat(first.path)).isDirectory()).toBe(true);
    expect((await fs.lstat(second.path)).isDirectory()).toBe(true);
  });

  it('restores a protected parent without overwriting an installation or creating privileged journals', async () => {
    const plugin = await bundle('Restore');
    await service.registerInventory([plugin]);
    const entry = (await service.move(plugin.id)).entries[0];
    vi.spyOn(fs, 'mkdir').mockImplementation(async (file, options) => {
      if (file === plugin.path) throw denied();
      return mkdir(file, options as never);
    });
    const result = await service.restore(entry.id);
    expect(result.plugin.id).toBe(plugin.id);
    expect(perform).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ action: 'restore', entryId: entry.id }),
    );
    expect(
      await fs.readFile(
        path.join(plugin.path, 'Contents', 'fixture.txt'),
        'utf8',
      ),
    ).toBe('preserved');
    expect(result.summary.entries).toEqual([]);
  });

  it('does not elevate a restore conflict', async () => {
    const plugin = await bundle('Conflict');
    await service.registerInventory([plugin]);
    const entry = (await service.move(plugin.id)).entries[0];
    await mkdir(plugin.path);
    await expect(service.restore(entry.id)).rejects.toThrow('already occupied');
    expect(perform).not.toHaveBeenCalled();
  });

  it('authorizes permanent deletion only for the verified stored payload, retaining outside files', async () => {
    const plugin = await bundle('Delete');
    await service.registerInventory([plugin]);
    const entry = (await service.move(plugin.id)).entries[0];
    const payload = path.join(vault, entry.id, 'payload');
    const outside = path.join(directory, 'canary');
    await fs.writeFile(outside, 'unchanged');
    vi.spyOn(fs, 'rm').mockImplementation(async (file, options) => {
      if (file === payload) throw denied();
      return rm(file, options);
    });
    expect((await service.empty([entry.id])).entries).toEqual([]);
    expect(perform).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ action: 'delete', entryId: entry.id }),
    );
    expect(await fs.readFile(outside, 'utf8')).toBe('unchanged');
  });

  it('retains the deleting journal and payload when delete authentication is cancelled', async () => {
    const plugin = await bundle('CancelledDelete');
    await service.registerInventory([plugin]);
    const entry = (await service.move(plugin.id)).entries[0];
    const payload = path.join(vault, entry.id, 'payload');
    vi.spyOn(fs, 'rm').mockImplementation(async (file, options) => {
      if (file === payload) throw denied();
      return rm(file, options);
    });
    perform.mockRejectedValueOnce(
      Object.assign(new Error('Administrator authorization cancelled.'), {
        code: 'AUTH_CANCELLED',
      }),
    );
    const result = await service.empty([entry.id]);
    expect(result.entries[0].status).toBe('deleting');
    expect(result.entries[0].canRestore).toBe(false);
    expect((await fs.lstat(payload)).isDirectory()).toBe(true);
    expect(result.warnings.join(' ')).toContain('cancelled');
  });

  it('refuses changed bundles before invoking the administrator adapter', async () => {
    const plugin = await bundle('Changed');
    await service.registerInventory([plugin]);
    await rename(plugin.path, `${plugin.path}.previous`);
    await mkdir(plugin.path);
    await expect(service.move(plugin.id)).rejects.toThrow('changed since');
    expect(perform).not.toHaveBeenCalled();
  });
});
