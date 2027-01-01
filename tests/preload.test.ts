import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  InventoryProgressEvent,
  InventoryScanProgress,
  InventorySummary,
  PluginManagerAPI,
} from '../src/shared/plugin';
import type { TrashProgress } from '../src/shared/trash';

const { contextBridge, ipcRenderer } = vi.hoisted(() => ({
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: { on: vi.fn(), invoke: vi.fn(), removeListener: vi.fn() },
}));

vi.mock('electron', () => ({ contextBridge, ipcRenderer }));

const progress: InventoryScanProgress = {
  phase: 'metadata',
  completedRoots: 2,
  totalRoots: 2,
  completedPlugins: 1,
  totalPlugins: 3,
  currentPath: '/test/Room.component',
  currentFormat: 'AU',
};
const summary: InventorySummary = {
  installations: [],
  scannedRoots: [],
  warnings: [],
};

describe('inventory progress bridge', () => {
  let api: PluginManagerAPI;

  beforeEach(async () => {
    vi.resetModules();
    vi.resetAllMocks();
    await import('../src/preload');
    api = contextBridge.exposeInMainWorld.mock.calls[0][1];
  });

  it('subscribes before scanning, forwards progress and removes its listener on success', async () => {
    const onProgress = vi.fn();
    ipcRenderer.invoke.mockImplementation(
      async (_channel: string, requestId: number) => {
        expect(ipcRenderer.on).toHaveBeenCalledWith(
          'inventory:progress',
          expect.any(Function),
        );
        const listener = ipcRenderer.on.mock.calls[0][1];
        listener({}, { requestId, progress } satisfies InventoryProgressEvent);
        return summary;
      },
    );
    expect(await api.scanInventory(onProgress)).toEqual(summary);
    expect(onProgress).toHaveBeenCalledExactlyOnceWith(progress);
    expect(ipcRenderer.removeListener).toHaveBeenCalledExactlyOnceWith(
      'inventory:progress',
      ipcRenderer.on.mock.calls[0][1],
    );
  });

  it('removes its listener when the scan rejects, including without a callback', async () => {
    ipcRenderer.invoke.mockRejectedValueOnce(new Error('Scan failed'));
    await expect(api.scanInventory()).rejects.toThrow('Scan failed');
    expect(ipcRenderer.removeListener).toHaveBeenCalledExactlyOnceWith(
      'inventory:progress',
      ipcRenderer.on.mock.calls[0][1],
    );
  });

  it('isolates overlapping requests instead of delivering another scan’s progress', async () => {
    let finishFirst!: (result: InventorySummary) => void;
    let finishSecond!: (result: InventorySummary) => void;
    ipcRenderer.invoke
      .mockReturnValueOnce(
        new Promise<InventorySummary>((resolve) => {
          finishFirst = resolve;
        }),
      )
      .mockReturnValueOnce(
        new Promise<InventorySummary>((resolve) => {
          finishSecond = resolve;
        }),
      );
    const first = vi.fn();
    const second = vi.fn();
    const firstScan = api.scanInventory(first);
    const secondScan = api.scanInventory(second);
    const [firstRequestId, secondRequestId] = ipcRenderer.invoke.mock.calls.map(
      (call) => call[1],
    );
    expect(firstRequestId).not.toBe(secondRequestId);
    for (const [, listener] of ipcRenderer.on.mock.calls)
      listener({}, { requestId: firstRequestId, progress });
    expect(first).toHaveBeenCalledExactlyOnceWith(progress);
    expect(second).not.toHaveBeenCalled();
    finishFirst(summary);
    finishSecond(summary);
    await Promise.all([firstScan, secondScan]);
    expect(ipcRenderer.removeListener).toHaveBeenCalledTimes(2);
  });

  it('only exposes fixed Trash channels and cleans progress listeners on success and cancellation', async () => {
    const update: TrashProgress = {
      phase: 'moving',
      completed: 0,
      total: 1,
      currentName: 'Room',
    };
    const callback = vi.fn();
    ipcRenderer.invoke.mockImplementation(
      async (channel: string, requestId: number) => {
        const listener = ipcRenderer.on.mock.calls.at(-1)![1];
        listener({}, { requestId: requestId + 1, progress: update });
        listener({}, { requestId, progress: update });
        return channel === 'trash:empty'
          ? null
          : { summary: { entries: [], warnings: [] }, plugin: null };
      },
    );
    await api.moveToTrash('AU:/example/Room.component', callback);
    expect(ipcRenderer.invoke).toHaveBeenLastCalledWith(
      'trash:move',
      expect.any(Number),
      'AU:/example/Room.component',
    );
    expect(callback).toHaveBeenCalledExactlyOnceWith(update);
    await api.restoreFromTrash('entry-id');
    expect(ipcRenderer.invoke).toHaveBeenLastCalledWith(
      'trash:restore',
      expect.any(Number),
      'entry-id',
    );
    expect(await api.emptyTrash()).toBeNull();
    expect(ipcRenderer.invoke).toHaveBeenLastCalledWith(
      'trash:empty',
      expect.any(Number),
      null,
    );
    expect(ipcRenderer.removeListener).toHaveBeenCalledTimes(3);
    for (const [channel] of ipcRenderer.removeListener.mock.calls)
      expect(channel).toBe('trash:progress');
  });

  it('removes Trash progress listener after a rejected operation', async () => {
    ipcRenderer.invoke.mockRejectedValueOnce(new Error('Permission denied'));
    await expect(api.moveToTrash('known-id')).rejects.toThrow(
      'Permission denied',
    );
    expect(ipcRenderer.removeListener).toHaveBeenCalledExactlyOnceWith(
      'trash:progress',
      ipcRenderer.on.mock.calls[0][1],
    );
  });

  it('lists Trash without exposing a filesystem path or creating a progress subscription', async () => {
    ipcRenderer.invoke.mockResolvedValueOnce({ entries: [], warnings: [] });
    expect(await api.listTrash()).toEqual({ entries: [], warnings: [] });
    expect(ipcRenderer.invoke).toHaveBeenCalledExactlyOnceWith('trash:list');
    expect(ipcRenderer.on).not.toHaveBeenCalled();
  });

  it('loads the saved session over a fixed read-only channel without paths or subscriptions', async () => {
    ipcRenderer.invoke.mockResolvedValueOnce(null);
    expect(await api.loadInventorySession()).toBeNull();
    expect(ipcRenderer.invoke).toHaveBeenCalledExactlyOnceWith(
      'inventory:load-session',
    );
    expect(ipcRenderer.on).not.toHaveBeenCalled();
  });

  it('exposes only the named application capabilities, never raw IPC', () => {
    expect(contextBridge.exposeInMainWorld).toHaveBeenCalledTimes(1);
    expect(contextBridge.exposeInMainWorld.mock.calls[0][0]).toBe(
      'pluginManager',
    );
    expect(Object.keys(api).sort()).toEqual([
      'emptyTrash',
      'listTrash',
      'loadInventorySession',
      'moveManyToTrash',
      'moveToTrash',
      'restoreFromTrash',
      'scanInventory',
    ]);
    for (const method of Object.values(api))
      expect(typeof method).toBe('function');
  });

  it.each(['scan', 'mutation'] as const)(
    'never forwards the privileged Electron event to a %s callback',
    async (kind) => {
      const callback = vi.fn();
      const event = { sender: { invoke: vi.fn(), send: vi.fn() } };
      ipcRenderer.invoke.mockImplementation(
        async (_channel: string, requestId: number) => {
          const listener = ipcRenderer.on.mock.calls.at(-1)![1];
          listener(event, { requestId, progress });
          return null;
        },
      );
      if (kind === 'scan') await api.scanInventory(callback);
      else await api.moveToTrash('unregistered-fixture', callback);
      expect(callback).toHaveBeenCalledExactlyOnceWith(progress);
      expect(callback.mock.calls[0]).not.toContain(event);
    },
  );

  it('sends a selected ID snapshot over a fixed batch channel and cleans correlated progress', async () => {
    const callback = vi.fn();
    const result = {
      summary: { entries: [], warnings: [] },
      moved: [],
      failures: [{ id: 'one', name: 'One', error: 'Denied' }],
      refreshError: null,
    };
    ipcRenderer.invoke.mockImplementation(
      async (channel: string, requestId: number) => {
        expect(channel).toBe('trash:move-many');
        const listener = ipcRenderer.on.mock.calls.at(-1)![1];
        const progress = {
          phase: 'moving',
          completed: 1,
          total: 2,
          currentName: 'One',
        };
        listener({}, { requestId: requestId + 1, progress });
        listener({}, { requestId, progress });
        return result;
      },
    );
    expect(await api.moveManyToTrash(['one', 'two'], callback)).toEqual(result);
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      'trash:move-many',
      expect.any(Number),
      ['one', 'two'],
    );
    expect(callback).toHaveBeenCalledTimes(1);
    expect(ipcRenderer.removeListener).toHaveBeenCalledExactlyOnceWith(
      'trash:progress',
      ipcRenderer.on.mock.calls[0][1],
    );
  });

  it.each(['cancel', 'reject'])(
    'removes the batch listener on %s',
    async (mode) => {
      if (mode === 'cancel') ipcRenderer.invoke.mockResolvedValueOnce(null);
      else
        ipcRenderer.invoke.mockRejectedValueOnce(
          new Error('Batch unavailable'),
        );
      if (mode === 'cancel')
        expect(await api.moveManyToTrash(['one'])).toBeNull();
      else
        await expect(api.moveManyToTrash(['one'])).rejects.toThrow(
          'Batch unavailable',
        );
      expect(ipcRenderer.removeListener).toHaveBeenCalledExactlyOnceWith(
        'trash:progress',
        ipcRenderer.on.mock.calls[0][1],
      );
    },
  );
});
