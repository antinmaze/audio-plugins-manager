import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginTrash as PluginTrashService } from '../src/main/trash/plugin-trash';
import type {
  InventoryScanProgress,
  InventorySummary,
  PluginInstallation,
} from '../src/shared/plugin';
import type {
  TrashEntry,
  TrashProgress,
  TrashSummary,
} from '../src/shared/trash';

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;

const {
  handlers,
  app,
  BrowserWindow,
  window,
  dialog,
  ipcMain,
  mkdir,
  PluginTrash,
  trash,
  scanInstalledPlugins,
  scanRoots,
  readBundleIcon,
  session,
} = vi.hoisted(() => {
  const handlers = new Map<string, Handler>();
  const trash = {
    registerInventory: vi.fn<PluginTrashService['registerInventory']>(),
    getCandidate: vi.fn<PluginTrashService['getCandidate']>(),
    list: vi.fn<PluginTrashService['list']>(),
    move: vi.fn<PluginTrashService['move']>(),
    restore: vi.fn<PluginTrashService['restore']>(),
    empty: vi.fn<PluginTrashService['empty']>(),
  };
  return {
    handlers,
    app: {
      requestSingleInstanceLock: vi.fn(),
      getPath: vi.fn(),
      on: vi.fn(),
      quit: vi.fn(),
      enableSandbox: vi.fn(),
      whenReady: vi.fn(),
    },
    BrowserWindow: Object.assign(vi.fn(), {
      fromWebContents: vi.fn(),
      getAllWindows: vi.fn(),
    }),
    window: { fixture: 'native application window' },
    dialog: { showMessageBox: vi.fn() },
    ipcMain: { handle: vi.fn() },
    // Fail-closed filesystem boundary; app readiness must never reach mkdir.
    mkdir: vi.fn(),
    PluginTrash: vi.fn(),
    trash,
    scanInstalledPlugins:
      vi.fn<
        typeof import('../src/main/inventory/scanner').scanInstalledPlugins
      >(),
    scanRoots: [
      {
        path: '/ipc-fixtures/plugins',
        format: 'VST3',
        scope: 'User',
        extensions: ['.vst3'],
      },
    ],
    readBundleIcon:
      vi.fn<
        typeof import('../src/main/inventory/bundle-icon').readBundleIcon
      >(),
    session: {
      load: vi.fn(),
      recordScan: vi.fn(),
      remove: vi.fn(),
      restore: vi.fn(),
      invalidate: vi.fn(),
    },
  };
});

vi.mock('electron', () => ({
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  protocol: { registerSchemesAsPrivileged: vi.fn() },
  Menu: { buildFromTemplate: vi.fn(), setApplicationMenu: vi.fn() },
}));
// Profile creation is verified with real temp files in application-branding tests.
// This IPC suite must never reach the actual application's data directory.
vi.mock('../src/main/application-branding', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../src/main/application-branding')
  >()),
  configureApplicationIdentity: vi.fn(),
}));
vi.mock('electron-squirrel-startup', () => ({ default: false }));
vi.mock('node:fs/promises', () => ({ default: { mkdir } }));
vi.mock('../src/main/trash/plugin-trash', () => ({ PluginTrash }));
vi.mock('../src/main/inventory/scanner', () => ({
  scanInstalledPlugins,
  scanRoots,
}));
vi.mock('../src/main/inventory/bundle-icon', () => ({ readBundleIcon }));
vi.mock('../src/main/inventory/inventory-session', () => ({
  InventorySession: vi.fn(function () {
    return session;
  }),
}));

const channels = [
  'inventory:scan',
  'inventory:load-session',
  'trash:list',
  'trash:move',
  'trash:restore',
  'trash:empty',
] as const;
const requestChannels = [
  'inventory:scan',
  'trash:move',
  'trash:restore',
  'trash:empty',
] as const;
const mutationChannels = [
  'trash:move',
  'trash:restore',
  'trash:empty',
] as const;
type Channel = (typeof channels)[number];

const plugin: PluginInstallation = {
  id: 'VST3:/ipc-fixtures/plugins/Room.vst3',
  name: 'Room',
  format: 'VST3',
  scope: 'User',
  path: '/ipc-fixtures/plugins/Room.vst3',
  version: '1.0.0',
  vendor: 'Fixture Vendor',
  bundleIdentifier: 'test.fixture.room',
  architecture: 'Universal',
  apparentSizeBytes: 123,
  signed: null,
  confidence: 'high',
  state: 'installed',
};
const entryId = '00000000-0000-4000-8000-000000000001';
const emptySummary: TrashSummary = { entries: [], warnings: [] };
const inventory: InventorySummary = {
  installations: [plugin],
  scannedRoots: ['/ipc-fixtures/plugins'],
  warnings: [],
};
const trashProgress: TrashProgress = {
  phase: 'preparing',
  completed: 0,
  total: 1,
  currentName: plugin.name,
};
const inventoryProgress: InventoryScanProgress = {
  phase: 'metadata',
  completedRoots: 1,
  totalRoots: 1,
  completedPlugins: 0,
  totalPlugins: 1,
  currentPath: plugin.path,
  currentFormat: plugin.format,
};

function makeEntry(overrides: Partial<TrashEntry> = {}): TrashEntry {
  return {
    id: entryId,
    plugin: { ...plugin },
    trashedAt: '2026-12-23T12:00:00.000Z',
    status: 'stored',
    canRestore: true,
    issue: null,
    ...overrides,
  };
}

let trustFixture: typeof import('../src/main/security/renderer-policy').trustRenderer;
function makeEvent(origin = 'audioplugins://app') {
  const frame: { origin?: string; url: string } = {
    origin,
    url: 'audioplugins://app/index.html',
  };
  const event = {
    senderFrame: frame,
    sender: {
      mainFrame: frame,
      isDestroyed: vi.fn(() => false),
      send: vi.fn(),
    },
  };
  trustFixture(event.sender, 'audioplugins://app/index.html');
  return event;
}

function invoke(channel: Channel, event: unknown, ...args: unknown[]) {
  const handler = handlers.get(channel);
  if (!handler) throw new Error(`IPC handler was not registered: ${channel}`);
  return handler(event, ...args);
}

function targetId(channel: Channel): string {
  return channel === 'trash:move' ? plugin.id : entryId;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function holdConfirmation() {
  const shown = deferred<void>();
  const result = deferred<{ response: number }>();
  dialog.showMessageBox.mockImplementationOnce(() => {
    shown.resolve();
    return result.promise;
  });
  return { shown: shown.promise, ...result };
}

function expectNoServiceCalls() {
  for (const method of Object.values(trash))
    expect(method).not.toHaveBeenCalled();
  expect(scanInstalledPlugins).not.toHaveBeenCalled();
  expect(dialog.showMessageBox).not.toHaveBeenCalled();
  expect(BrowserWindow.fromWebContents).not.toHaveBeenCalled();
}

function emitServiceProgress() {
  trash.move.mockImplementation(async (_id, onProgress) => {
    onProgress?.(trashProgress);
    return emptySummary;
  });
  trash.restore.mockImplementation(async (_id, onProgress) => {
    onProgress?.(trashProgress);
    return { summary: emptySummary, plugin };
  });
  trash.empty.mockImplementation(async (_ids, onProgress) => {
    onProgress?.(trashProgress);
    return emptySummary;
  });
  scanInstalledPlugins.mockImplementation(async (options) => {
    options?.onProgress?.(inventoryProgress);
    return inventory;
  });
}

describe('registered main-process Trash IPC handlers', () => {
  beforeEach(async () => {
    vi.resetModules();
    vi.resetAllMocks();
    handlers.clear();
    app.requestSingleInstanceLock.mockReturnValue(true);
    app.getPath.mockImplementation((name: string) => {
      if (name !== 'userData') throw new Error(`Unexpected app path: ${name}`);
      return '/ipc-fixtures/user-data';
    });
    // Never resolve readiness: no createWindow, filesystem setup or real scan.
    app.whenReady.mockReturnValue(new Promise<void>(() => {}));
    ipcMain.handle.mockImplementation((channel: string, handler: Handler) => {
      if (handlers.has(channel))
        throw new Error(`Duplicate IPC registration: ${channel}`);
      handlers.set(channel, handler);
    });
    PluginTrash.mockImplementation(function () {
      return trash;
    });
    BrowserWindow.fromWebContents.mockReturnValue(window);
    dialog.showMessageBox.mockResolvedValue({ response: 1 });
    trash.registerInventory.mockResolvedValue(undefined);
    trash.getCandidate.mockReturnValue(plugin);
    trash.list.mockResolvedValue({ entries: [makeEntry()], warnings: [] });
    trash.move.mockResolvedValue(emptySummary);
    trash.restore.mockResolvedValue({ summary: emptySummary, plugin });
    trash.empty.mockResolvedValue(emptySummary);
    scanInstalledPlugins.mockResolvedValue(inventory);
    session.load.mockResolvedValue(null);
    session.recordScan.mockImplementation(async (value) => value);
    session.remove.mockResolvedValue(undefined);
    session.restore.mockResolvedValue(undefined);
    session.invalidate.mockResolvedValue(undefined);
    mkdir.mockRejectedValue(new Error('Filesystem setup must not run'));

    await import('../src/main');
    trustFixture = (await import('../src/main/security/renderer-policy'))
      .trustRenderer;
  });

  afterEach(() => {
    expect(mkdir).not.toHaveBeenCalled();
    expect(BrowserWindow).not.toHaveBeenCalled();
    expect(BrowserWindow.getAllWindows).not.toHaveBeenCalled();
    expect(readBundleIcon).not.toHaveBeenCalled();
  });

  it('registers the real handlers without starting Electron or filesystem work', () => {
    expect([...handlers.keys()].sort()).toEqual(
      [...channels, 'trash:move-many'].sort(),
    );
    expect(ipcMain.handle).toHaveBeenCalledTimes(channels.length + 1);
    expect(app.requestSingleInstanceLock).toHaveBeenCalledExactlyOnceWith();
    expect(app.whenReady).toHaveBeenCalledExactlyOnceWith();
    expect(app.quit).not.toHaveBeenCalled();
    expect(PluginTrash).toHaveBeenCalledExactlyOnceWith(
      '/ipc-fixtures/user-data/PluginTrash',
      scanRoots,
    );
    expectNoServiceCalls();
  });

  it('restores display-only inventory without rescanning or authorizing stale files', async () => {
    const saved = {
      ...inventory,
      fromCache: true,
      scannedAt: '2026-12-31T12:00:00.000Z',
    };
    session.load.mockResolvedValueOnce(saved);
    expect(await invoke('inventory:load-session', makeEvent())).toEqual(saved);
    expect(session.load).toHaveBeenCalledExactlyOnceWith();
    expect(scanInstalledPlugins).not.toHaveBeenCalled();
    expect(trash.registerInventory).not.toHaveBeenCalled();
    expect(trash.getCandidate).not.toHaveBeenCalled();
  });

  it('does not read the inventory cache for an unauthorized frame', async () => {
    await expect(
      invoke('inventory:load-session', makeEvent('https://outside.invalid')),
    ).rejects.toThrow('Unauthorized IPC sender');
    expect(session.load).not.toHaveBeenCalled();
  });

  it('records only a successful scan and preserves the previous cache on scanner failure', async () => {
    await invoke('inventory:scan', makeEvent(), 1);
    expect(session.recordScan).toHaveBeenCalledExactlyOnceWith(inventory);
    session.recordScan.mockClear();
    scanInstalledPlugins.mockRejectedValueOnce(new Error('Scan unavailable'));
    await expect(invoke('inventory:scan', makeEvent(), 2)).rejects.toThrow(
      'Scan unavailable',
    );
    expect(session.recordScan).not.toHaveBeenCalled();
    expect(session.invalidate).not.toHaveBeenCalled();
  });

  it('updates the cache only after a successful move or restore, never on cancellation', async () => {
    dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });
    expect(await invoke('trash:move', makeEvent(), 1, plugin.id)).toBeNull();
    expect(session.remove).not.toHaveBeenCalled();
    await invoke('trash:move', makeEvent(), 2, plugin.id);
    expect(session.remove).toHaveBeenCalledExactlyOnceWith([plugin.id]);
    await invoke('trash:restore', makeEvent(), 3, entryId);
    expect(session.restore).toHaveBeenCalledExactlyOnceWith(plugin);
  });

  it('never obtains move authorization from the saved inventory after reopening', async () => {
    session.load.mockResolvedValueOnce({ ...inventory, fromCache: true });
    await invoke('inventory:load-session', makeEvent());
    trash.getCandidate.mockImplementationOnce(() => {
      throw new Error('Scan this plugin again before moving it.');
    });
    await expect(
      invoke('trash:move', makeEvent(), 1, plugin.id),
    ).rejects.toThrow('Scan this plugin again');
    expect(trash.registerInventory).not.toHaveBeenCalled();
    expect(trash.move).not.toHaveBeenCalled();
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
  });

  it('does not report a completed move as failed when optional cache updating rejects', async () => {
    session.remove.mockRejectedValueOnce(new Error('Cache unavailable'));
    expect(await invoke('trash:move', makeEvent(), 1, plugin.id)).toEqual({
      summary: emptySummary,
      plugin,
    });
    expect(session.invalidate).toHaveBeenCalledExactlyOnceWith();
  });

  it('does not replace a successful scan with an error when persistence warns', async () => {
    const result = {
      ...inventory,
      fromCache: false,
      cacheWarning: 'Could not save inventory cache',
    };
    session.recordScan.mockResolvedValueOnce(result);
    expect(await invoke('inventory:scan', makeEvent(), 1)).toEqual(result);
  });

  describe.each(channels)('%s sender authorization', (channel) => {
    it.each([
      'untrusted origin',
      'lookalike origin',
      'missing origin',
      'missing frame',
      'null frame',
      'subframe with allowed origin',
    ])('rejects %s before invoking any service', async (kind) => {
      const event = makeEvent();
      let senderFrame: typeof event.senderFrame | null | undefined =
        event.senderFrame;
      if (kind === 'untrusted origin')
        event.senderFrame.origin = 'https://untrusted.example';
      if (kind === 'lookalike origin')
        event.senderFrame.origin = 'http://localhost:5173.untrusted.example';
      if (kind === 'missing origin') delete event.senderFrame.origin;
      if (kind === 'missing frame') senderFrame = undefined;
      if (kind === 'null frame') senderFrame = null;
      if (kind === 'subframe with allowed origin')
        senderFrame = {
          origin: 'audioplugins://app',
          url: 'audioplugins://app/index.html',
        };

      await expect(
        invoke(channel, { ...event, senderFrame }, 1, targetId(channel)),
      ).rejects.toThrow('Unauthorized IPC sender');

      expectNoServiceCalls();
      expect(event.sender.send).not.toHaveBeenCalled();
    });
  });

  it.each(['audioplugins://app'])(
    'accepts the exact allowed main-frame origin %s',
    async (origin) => {
      await expect(invoke('trash:list', makeEvent(origin))).resolves.toEqual({
        entries: [makeEntry()],
        warnings: [],
      });
      expect(trash.list).toHaveBeenCalledExactlyOnceWith();
    },
  );

  it.each(['file://', 'http://localhost:5173', 'http://localhost:3000'])(
    'rejects formerly trusted origin %s on every channel before service access',
    async (origin) => {
      for (const channel of [...channels, 'trash:move-many'] as const) {
        await expect(
          handlers.get(channel)!(makeEvent(origin), 1, plugin.id),
        ).rejects.toThrow('Unauthorized IPC sender');
      }
      expectNoServiceCalls();
    },
  );

  it.each(['file:///tmp/other.html', 'audioplugins://app/other.html'])(
    'rejects a registered owner after its main document changes to %s',
    async (url) => {
      const event = makeEvent();
      event.senderFrame.url = url;
      for (const handler of handlers.values()) {
        await expect(handler(event, 1, plugin.id)).rejects.toThrow(
          'Unauthorized IPC sender',
        );
      }
      expectNoServiceCalls();
    },
  );

  describe.each(requestChannels)('%s request identifiers', (channel) => {
    it.each([
      ['undefined', undefined],
      ['null', null],
      ['zero', 0],
      ['negative', -1],
      ['fractional', 1.5],
      ['unsafe integer', Number.MAX_SAFE_INTEGER + 1],
      ['NaN', Number.NaN],
      ['infinite', Number.POSITIVE_INFINITY],
      ['string', '1'],
      ['boolean', true],
      ['object', {}],
      ['array', [1]],
    ])('rejects %s before invoking any service', async (_label, requestId) => {
      const event = makeEvent();
      // Intentionally strict: undefined must not bypass the IPC request contract.
      await expect(
        invoke(channel, event, requestId, targetId(channel)),
      ).rejects.toThrow('Invalid request identifier');
      expectNoServiceCalls();
      expect(event.sender.send).not.toHaveBeenCalled();
    });

    it('rejects an omitted request identifier', async () => {
      await expect(invoke(channel, makeEvent())).rejects.toThrow(
        'Invalid request identifier',
      );
      expectNoServiceCalls();
    });
  });

  describe.each(['trash:move', 'trash:restore'] as const)(
    '%s plugin identifiers',
    (channel) => {
      it.each([undefined, null, 123, {}, 'x'.repeat(4097)])(
        'rejects malformed or oversized identifier %# before service access',
        async (id) => {
          await expect(invoke(channel, makeEvent(), 1, id)).rejects.toThrow(
            'Invalid plugin identifier',
          );
          expectNoServiceCalls();
        },
      );
    },
  );

  it.each(['unregistered-id', '../../outside', '/outside/Room.vst3', ''])(
    'delegates arbitrary move ID %j to getCandidate and propagates its refusal',
    async (id) => {
      const error = new Error('Scan this plugin again before moving it.');
      trash.getCandidate.mockImplementationOnce(() => {
        throw error;
      });
      await expect(invoke('trash:move', makeEvent(), 1, id)).rejects.toBe(
        error,
      );
      expect(trash.getCandidate).toHaveBeenCalledExactlyOnceWith(id);
      expect(dialog.showMessageBox).not.toHaveBeenCalled();
      expect(trash.move).not.toHaveBeenCalled();
      expect(trash.list).not.toHaveBeenCalled();
    },
  );

  it('defaults the native move confirmation to Cancel and cancellation never moves', async () => {
    const event = makeEvent();
    dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });

    await expect(invoke('trash:move', event, 1, plugin.id)).resolves.toBeNull();

    expect(BrowserWindow.fromWebContents).toHaveBeenCalledExactlyOnceWith(
      event.sender,
    );
    expect(dialog.showMessageBox).toHaveBeenCalledExactlyOnceWith(window, {
      type: 'warning',
      message: `Move “${plugin.name}” to internal Trash?`,
      detail: expect.any(String),
      buttons: ['Cancel', 'Move to Trash'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    expect(trash.getCandidate).toHaveBeenCalledExactlyOnceWith(plugin.id);
    expect(trash.move).not.toHaveBeenCalled();
    expect(event.sender.send).not.toHaveBeenCalled();
  });

  it('confirms the exact installation path, format and presets/licenses warning before moving', async () => {
    await expect(
      invoke('trash:move', makeEvent(), 7, plugin.id),
    ).resolves.toEqual({ summary: emptySummary, plugin });

    const [, options] = dialog.showMessageBox.mock.calls[0];
    expect(options.detail).toContain(
      'Close your DAW and all audio applications first.',
    );
    expect(options.detail).toContain(
      `Only this ${plugin.format} installation will be moved:\n${plugin.path}\n`,
    );
    expect(options.detail).toContain(
      'Presets, licenses and other formats are not removed.',
    );
    expect(options.detail).toContain(
      'restore the bundle to this exact location',
    );
    expect(trash.move).toHaveBeenCalledExactlyOnceWith(
      plugin.id,
      expect.any(Function),
    );
  });

  it('refuses to mutate when the sender has no application window', async () => {
    BrowserWindow.fromWebContents.mockReturnValueOnce(null);
    await expect(
      invoke('trash:move', makeEvent(), 1, plugin.id),
    ).rejects.toThrow('The application window is no longer available.');
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
    expect(trash.move).not.toHaveBeenCalled();
  });

  it('propagates restore conflicts unchanged and warns that existing installations are never overwritten', async () => {
    const error = Object.assign(
      new Error(
        'The original location is already occupied. Nothing was overwritten.',
      ),
      { code: 'EEXIST' },
    );
    trash.restore.mockRejectedValueOnce(error);
    await expect(invoke('trash:restore', makeEvent(), 1, entryId)).rejects.toBe(
      error,
    );
    expect(trash.restore).toHaveBeenCalledExactlyOnceWith(
      entryId,
      expect.any(Function),
    );
    expect(dialog.showMessageBox).toHaveBeenCalledExactlyOnceWith(
      window,
      expect.objectContaining({
        detail: expect.stringContaining(`${plugin.path}\n`),
        buttons: ['Cancel', 'Restore plugin'],
        defaultId: 0,
        cancelId: 0,
      }),
    );
    expect(dialog.showMessageBox.mock.calls[0][1].detail).toContain(
      'An existing installation will never be overwritten.',
    );
    expect(trash.move).not.toHaveBeenCalled();
    expect(trash.empty).not.toHaveBeenCalled();
  });

  it.each(['missing', 'not restorable'])(
    'refuses a %s restore entry before confirmation',
    async (kind) => {
      trash.list.mockResolvedValueOnce({
        entries: kind === 'missing' ? [] : [makeEntry({ canRestore: false })],
        warnings: [],
      });
      await expect(
        invoke('trash:restore', makeEvent(), 1, entryId),
      ).rejects.toThrow(
        'This item cannot be restored. Refresh Trash for details.',
      );
      expect(dialog.showMessageBox).not.toHaveBeenCalled();
      expect(trash.restore).not.toHaveBeenCalled();
    },
  );

  it('leaves a restore entry untouched when native confirmation is cancelled', async () => {
    dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });
    await expect(
      invoke('trash:restore', makeEvent(), 1, entryId),
    ).resolves.toBeNull();
    expect(trash.restore).not.toHaveBeenCalled();
    expect(trash.move).not.toHaveBeenCalled();
    expect(trash.empty).not.toHaveBeenCalled();
  });

  it('empties only the verified non-attention ID snapshot captured before confirmation', async () => {
    const stored = makeEntry();
    const deleting = makeEntry({
      id: 'verified-deleting',
      status: 'deleting',
      canRestore: false,
    });
    const attention = makeEntry({
      id: 'unverified',
      status: 'attention',
      canRestore: false,
    });
    const summary: TrashSummary = {
      entries: [stored, attention, deleting],
      warnings: [],
    };
    trash.list.mockResolvedValue(summary);
    const confirmation = holdConfirmation();
    const operation = invoke('trash:empty', makeEvent(), 1);
    await confirmation.shown;

    // A later arrival must not join an already-confirmed destructive batch.
    summary.entries.push(makeEntry({ id: 'arrived-during-confirmation' }));
    confirmation.resolve({ response: 1 });
    await expect(operation).resolves.toEqual({
      summary: emptySummary,
      plugin: null,
    });

    expect(trash.list).toHaveBeenCalledExactlyOnceWith();
    expect(trash.empty).toHaveBeenCalledExactlyOnceWith(
      [stored.id, deleting.id],
      expect.any(Function),
    );
  });

  it('defaults empty confirmation to Cancel and leaves every entry untouched on cancellation', async () => {
    const summary: TrashSummary = {
      entries: [
        makeEntry(),
        makeEntry({ id: 'unverified', status: 'attention', canRestore: false }),
      ],
      warnings: ['Unverified item preserved'],
    };
    const before = structuredClone(summary);
    trash.list.mockResolvedValueOnce(summary);
    dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });
    await expect(invoke('trash:empty', makeEvent(), 1)).resolves.toBeNull();
    expect(dialog.showMessageBox).toHaveBeenCalledExactlyOnceWith(
      window,
      expect.objectContaining({
        buttons: ['Cancel', 'Delete permanently'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        type: 'warning',
      }),
    );
    expect(summary).toEqual(before);
    expect(trash.empty).not.toHaveBeenCalled();
    expect(trash.move).not.toHaveBeenCalled();
    expect(trash.restore).not.toHaveBeenCalled();
  });

  it.each([1, 2])(
    'explicitly warns that permanently deleting %i verified bundles is irreversible',
    async (count) => {
      trash.list.mockResolvedValueOnce({
        entries: [
          ...Array.from({ length: count }, (_unused, index) =>
            makeEntry({ id: `verified-${index}` }),
          ),
          makeEntry({
            id: 'unverified',
            status: 'attention',
            canRestore: false,
          }),
        ],
        warnings: [],
      });
      await invoke('trash:empty', makeEvent(), 1);
      const [, options] = dialog.showMessageBox.mock.calls[0];
      expect(options.message).toBe(
        `Permanently delete ${count} bundle${count === 1 ? '' : 's'}?`,
      );
      expect(options.detail).toContain(
        'permanently deletes the verified bundles',
      );
      expect(options.detail).toContain('This cannot be undone.');
      expect(options.detail).toContain(
        'They will NOT be moved to the macOS Trash.',
      );
      expect(options.detail).toContain('original vendor installer');
      expect(options.detail).toContain(
        'Items that cannot be verified are preserved.',
      );
    },
  );

  it.each(['empty', 'attention only'])(
    'does not confirm or delete when Trash is %s',
    async (kind) => {
      const summary: TrashSummary = {
        entries:
          kind === 'empty'
            ? []
            : [makeEntry({ status: 'attention', canRestore: false })],
        warnings: [],
      };
      trash.list.mockResolvedValueOnce(summary);
      await expect(invoke('trash:empty', makeEvent(), 1)).resolves.toEqual({
        summary,
        plugin: null,
      });
      expect(dialog.showMessageBox).not.toHaveBeenCalled();
      expect(trash.empty).not.toHaveBeenCalled();
    },
  );

  describe.each(requestChannels)('%s progress', (channel) => {
    it('sends progress only to the requesting sender with its exact request ID', async () => {
      emitServiceProgress();
      const first = makeEvent();
      const second = makeEvent();
      const unrelated = makeEvent();
      const progressChannel =
        channel === 'inventory:scan' ? 'inventory:progress' : 'trash:progress';
      const progress =
        channel === 'inventory:scan' ? inventoryProgress : trashProgress;

      await invoke(channel, first, 41, targetId(channel));
      expect(second.sender.send).not.toHaveBeenCalled();
      await invoke(channel, second, 42, targetId(channel));

      expect(first.sender.send).toHaveBeenCalledExactlyOnceWith(
        progressChannel,
        { requestId: 41, progress },
      );
      expect(second.sender.send).toHaveBeenCalledExactlyOnceWith(
        progressChannel,
        { requestId: 42, progress },
      );
      expect(unrelated.sender.send).not.toHaveBeenCalled();
    });

    it('never sends progress after an authorized sender is destroyed', async () => {
      emitServiceProgress();
      const event = makeEvent();
      event.sender.isDestroyed.mockReturnValueOnce(false).mockReturnValue(true);
      await invoke(channel, event, 99, targetId(channel));
      expect(event.sender.isDestroyed).toHaveBeenCalledTimes(2);
      expect(event.sender.send).not.toHaveBeenCalled();
    });
  });

  it('registers only the mocked scan results and supplies the mocked icon reader', async () => {
    await expect(invoke('inventory:scan', makeEvent(), 1)).resolves.toBe(
      inventory,
    );
    expect(scanInstalledPlugins).toHaveBeenCalledExactlyOnceWith({
      readIcon: readBundleIcon,
      scanRoot: expect.any(Function),
      onProgress: expect.any(Function),
    });
    expect(trash.registerInventory).toHaveBeenCalledExactlyOnceWith(
      inventory.installations,
    );
  });

  describe.each(mutationChannels)('%s operation lock', (channel) => {
    it('blocks every concurrent mutation and scan while native confirmation is pending', async () => {
      const confirmation = holdConfirmation();
      const operation = invoke(channel, makeEvent(), 1, targetId(channel));
      await confirmation.shown;
      const callsBefore = Object.values(trash).map(
        (method) => method.mock.calls.length,
      );

      for (const contender of requestChannels) {
        await expect(
          invoke(contender, makeEvent(), 2, targetId(contender)),
        ).rejects.toThrow(
          'A scan or file operation is already running. Wait for it to finish.',
        );
      }

      expect(
        Object.values(trash).map((method) => method.mock.calls.length),
      ).toEqual(callsBefore);
      expect(scanInstalledPlugins).not.toHaveBeenCalled();
      expect(dialog.showMessageBox).toHaveBeenCalledTimes(1);
      confirmation.resolve({ response: 0 });
      await expect(operation).resolves.toBeNull();
      await expect(invoke('inventory:scan', makeEvent(), 3)).resolves.toBe(
        inventory,
      );
    });

    it('releases the busy flag when native confirmation rejects', async () => {
      const confirmation = holdConfirmation();
      const error = new Error('Native confirmation failed');
      const operation = invoke(channel, makeEvent(), 1, targetId(channel));
      const rejected = expect(operation).rejects.toBe(error);
      await confirmation.shown;
      confirmation.reject(error);
      await rejected;
      expect(trash.move).not.toHaveBeenCalled();
      expect(trash.restore).not.toHaveBeenCalled();
      expect(trash.empty).not.toHaveBeenCalled();
      await expect(invoke('inventory:scan', makeEvent(), 2)).resolves.toBe(
        inventory,
      );
    });
  });

  it.each(requestChannels)(
    'releases the busy flag after a %s service rejection',
    async (channel) => {
      const error = new Error('Injected service failure');
      if (channel === 'inventory:scan')
        scanInstalledPlugins.mockRejectedValueOnce(error);
      if (channel === 'trash:move') trash.move.mockRejectedValueOnce(error);
      if (channel === 'trash:restore')
        trash.restore.mockRejectedValueOnce(error);
      if (channel === 'trash:empty') trash.empty.mockRejectedValueOnce(error);

      await expect(
        invoke(channel, makeEvent(), 1, targetId(channel)),
      ).rejects.toBe(error);
      await expect(
        invoke('trash:move', makeEvent(), 2, plugin.id),
      ).resolves.toEqual({ summary: emptySummary, plugin });
    },
  );
});
