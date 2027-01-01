import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginTrash as PluginTrashService } from '../src/main/trash/plugin-trash';
import type {
  InventorySummary,
  PluginInstallation,
} from '../src/shared/plugin';
import type {
  TrashBatchResult,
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
  inventorySession,
} = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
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
  window: { fixture: 'native batch confirmation window' },
  dialog: { showMessageBox: vi.fn() },
  ipcMain: { handle: vi.fn() },
  // Fail closed: readiness stays pending and no filesystem API is real.
  mkdir: vi.fn(),
  PluginTrash: vi.fn(),
  trash: {
    registerInventory: vi.fn<PluginTrashService['registerInventory']>(),
    getCandidate: vi.fn<PluginTrashService['getCandidate']>(),
    list: vi.fn<PluginTrashService['list']>(),
    move: vi.fn<PluginTrashService['move']>(),
    moveMany: vi.fn<PluginTrashService['moveMany']>(),
    restore: vi.fn<PluginTrashService['restore']>(),
    empty: vi.fn<PluginTrashService['empty']>(),
  },
  scanInstalledPlugins:
    vi.fn<
      typeof import('../src/main/inventory/scanner').scanInstalledPlugins
    >(),
  scanRoots: [
    {
      path: '/batch-ipc-fixtures/plugins',
      format: 'VST3',
      scope: 'User',
      extensions: ['.vst3'],
    },
  ],
  readBundleIcon:
    vi.fn<typeof import('../src/main/inventory/bundle-icon').readBundleIcon>(),
  inventorySession: {
    load: vi.fn(),
    recordScan: vi.fn(),
    remove: vi.fn(),
    restore: vi.fn(),
    invalidate: vi.fn(),
  },
}));

vi.mock('electron', () => ({
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  protocol: { registerSchemesAsPrivileged: vi.fn() },
  Menu: { buildFromTemplate: vi.fn(), setApplicationMenu: vi.fn() },
}));
// Keep this fail-closed IPC fixture out of the real application profile.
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
    return inventorySession;
  }),
}));

const operationChannels = [
  'inventory:scan',
  'trash:move-many',
  'trash:move',
  'trash:restore',
  'trash:empty',
] as const;
type OperationChannel = (typeof operationChannels)[number];
const entryId = '00000000-0000-4000-8000-000000000001';
const busyMessage =
  'A scan or file operation is already running. Wait for it to finish.';
const invalidSelectionMessage =
  'Select between 1 and 1000 valid plugin identifiers.';
const emptySummary: TrashSummary = { entries: [], warnings: [] };
const plugins: PluginInstallation[] = [
  {
    id: 'VST3:/batch-ipc-fixtures/User Plug-ins/Écho Deluxe.vst3',
    name: 'Écho Deluxe',
    format: 'VST3',
    scope: 'User',
    path: '/batch-ipc-fixtures/User Plug-ins/Écho Deluxe.vst3',
    version: '1.0.0',
    vendor: 'Fixture Vendor',
    bundleIdentifier: 'test.fixture.echo',
    architecture: 'Universal',
    apparentSizeBytes: 123,
    signed: null,
    confidence: 'high',
    state: 'installed',
  },
  {
    id: 'AU:/batch-ipc-fixtures/System Plug-ins/Écho Deluxe.component',
    name: 'Écho Deluxe',
    format: 'AU',
    scope: 'System',
    path: '/batch-ipc-fixtures/System Plug-ins/Écho Deluxe.component',
    version: null,
    vendor: null,
    bundleIdentifier: null,
    architecture: 'Universal',
    apparentSizeBytes: 456,
    signed: null,
    confidence: 'high',
    state: 'installed',
  },
  {
    id: 'CLAP:/batch-ipc-fixtures/plugins/Tape.clap',
    name: 'Tape',
    format: 'CLAP',
    scope: 'User',
    path: '/batch-ipc-fixtures/plugins/Tape.clap',
    version: null,
    vendor: null,
    bundleIdentifier: null,
    architecture: 'Universal',
    apparentSizeBytes: 789,
    signed: null,
    confidence: 'high',
    state: 'installed',
  },
];
const ids = plugins.map((plugin) => plugin.id);
const inventory: InventorySummary = {
  installations: plugins,
  scannedRoots: ['/batch-ipc-fixtures/plugins'],
  warnings: [],
};
const batchResult: TrashBatchResult = {
  summary: emptySummary,
  moved: plugins,
  failures: [],
  refreshError: null,
};
const progress: TrashProgress = {
  phase: 'moving',
  completed: 1,
  total: 3,
  currentName: plugins[0].name,
};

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

function invoke(channel: string, event: unknown, ...args: unknown[]) {
  const handler = handlers.get(channel);
  if (!handler) throw new Error(`IPC handler was not registered: ${channel}`);
  return handler(event, ...args);
}

function invokeBatch(
  event: unknown = makeEvent(),
  requestId: unknown = 1,
  selection: unknown = ids,
) {
  return invoke('trash:move-many', event, requestId, selection);
}

function invokeOperation(channel: OperationChannel, requestId: number) {
  if (channel === 'trash:move-many') return invokeBatch(makeEvent(), requestId);
  return invoke(
    channel,
    makeEvent(),
    requestId,
    channel === 'trash:move' ? ids[0] : entryId,
  );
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
  const response = deferred<{ response: number }>();
  dialog.showMessageBox.mockImplementationOnce(() => {
    shown.resolve();
    return response.promise;
  });
  return { shown: shown.promise, ...response };
}

function expectNoMutations() {
  expect(trash.registerInventory).not.toHaveBeenCalled();
  expect(trash.move).not.toHaveBeenCalled();
  expect(trash.moveMany).not.toHaveBeenCalled();
  expect(trash.restore).not.toHaveBeenCalled();
  expect(trash.empty).not.toHaveBeenCalled();
}

function expectNoServiceCalls() {
  for (const method of Object.values(trash))
    expect(method).not.toHaveBeenCalled();
  expect(scanInstalledPlugins).not.toHaveBeenCalled();
  expect(dialog.showMessageBox).not.toHaveBeenCalled();
  expect(BrowserWindow.fromWebContents).not.toHaveBeenCalled();
}

function serviceCallCounts() {
  return [
    ...Object.values(trash).map((method) => method.mock.calls.length),
    scanInstalledPlugins.mock.calls.length,
    dialog.showMessageBox.mock.calls.length,
    BrowserWindow.fromWebContents.mock.calls.length,
  ];
}

describe('registered trash:move-many main-process IPC handler', () => {
  beforeEach(async () => {
    vi.resetModules();
    vi.resetAllMocks();
    handlers.clear();
    app.requestSingleInstanceLock.mockReturnValue(true);
    app.getPath.mockImplementation((name: string) => {
      if (name !== 'userData') throw new Error(`Unexpected app path: ${name}`);
      return '/batch-ipc-fixtures/user-data';
    });
    // Never start a real window, filesystem initialization, or plugin scan.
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
    trash.getCandidate.mockImplementation((id) => {
      const plugin = plugins.find((candidate) => candidate.id === id);
      if (!plugin) throw new Error('Scan this plugin again before moving it.');
      return plugin;
    });
    trash.list.mockResolvedValue({
      entries: [
        {
          id: entryId,
          plugin: plugins[0],
          trashedAt: '2026-12-23T12:00:00.000Z',
          status: 'stored',
          canRestore: true,
          issue: null,
        },
      ],
      warnings: [],
    });
    trash.move.mockResolvedValue(emptySummary);
    trash.moveMany.mockResolvedValue(batchResult);
    trash.restore.mockResolvedValue({
      summary: emptySummary,
      plugin: plugins[0],
    });
    trash.empty.mockResolvedValue(emptySummary);
    scanInstalledPlugins.mockResolvedValue(inventory);
    inventorySession.load.mockResolvedValue(null);
    inventorySession.recordScan.mockImplementation(async (value) => value);
    inventorySession.remove.mockResolvedValue(undefined);
    inventorySession.restore.mockResolvedValue(undefined);
    inventorySession.invalidate.mockResolvedValue(undefined);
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

  it('registers the batch handler without resolving readiness or touching plugins', () => {
    expect([...handlers.keys()]).toEqual([
      'inventory:scan',
      'inventory:load-session',
      'trash:list',
      'trash:move-many',
      'trash:move',
      'trash:restore',
      'trash:empty',
    ]);
    expect(ipcMain.handle).toHaveBeenCalledTimes(7);
    expect(app.whenReady).toHaveBeenCalledExactlyOnceWith();
    expect(app.requestSingleInstanceLock).toHaveBeenCalledExactlyOnceWith();
    expect(app.quit).not.toHaveBeenCalled();
    expect(PluginTrash).toHaveBeenCalledExactlyOnceWith(
      '/batch-ipc-fixtures/user-data/PluginTrash',
      scanRoots,
    );
    expectNoServiceCalls();
  });

  it('removes only successful installations from the persisted inventory', async () => {
    trash.moveMany.mockResolvedValueOnce({
      ...batchResult,
      moved: [plugins[0]],
      failures: [{ id: plugins[1].id, name: plugins[1].name, error: 'Denied' }],
    });
    await invokeBatch();
    expect(inventorySession.remove).toHaveBeenCalledExactlyOnceWith([
      plugins[0].id,
    ]);
    expect(inventorySession.restore).not.toHaveBeenCalled();
  });

  it('does not update the persisted inventory after a cancelled batch', async () => {
    dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });
    expect(await invokeBatch()).toBeNull();
    expect(inventorySession.remove).not.toHaveBeenCalled();
    expect(inventorySession.invalidate).not.toHaveBeenCalled();
  });

  it('retains the successful batch outcome even if cache updating fails', async () => {
    inventorySession.remove.mockRejectedValueOnce(
      new Error('Cache unavailable'),
    );
    expect(await invokeBatch()).toEqual(batchResult);
    expect(inventorySession.invalidate).toHaveBeenCalledExactlyOnceWith();
  });

  it('invalidates persisted history if the batch outcome is uncertain', async () => {
    trash.moveMany.mockRejectedValueOnce(
      new Error('Unexpected refresh failure'),
    );
    await expect(invokeBatch()).rejects.toThrow('Unexpected refresh failure');
    expect(inventorySession.invalidate).toHaveBeenCalledExactlyOnceWith();
    expect(inventorySession.remove).not.toHaveBeenCalled();
  });

  describe('authorization and request identifiers', () => {
    it.each([
      'untrusted origin',
      'lookalike origin',
      'unexpected port',
      'missing origin',
      'missing frame',
      'null frame',
      'allowed-origin subframe',
    ])('rejects %s before inspecting IDs or calling services', async (kind) => {
      const event = makeEvent();
      let senderFrame: typeof event.senderFrame | null | undefined =
        event.senderFrame;
      if (kind === 'untrusted origin')
        event.senderFrame.origin = 'https://untrusted.example';
      if (kind === 'lookalike origin')
        event.senderFrame.origin = 'http://localhost:5173.untrusted.example';
      if (kind === 'unexpected port')
        event.senderFrame.origin = 'http://localhost:5174';
      if (kind === 'missing origin') delete event.senderFrame.origin;
      if (kind === 'missing frame') senderFrame = undefined;
      if (kind === 'null frame') senderFrame = null;
      if (kind === 'allowed-origin subframe')
        senderFrame = {
          origin: 'audioplugins://app',
          url: 'audioplugins://app/index.html',
        };

      await expect(invokeBatch({ ...event, senderFrame })).rejects.toThrow(
        'Unauthorized IPC sender',
      );
      expectNoServiceCalls();
      expect(event.sender.send).not.toHaveBeenCalled();
    });

    it('checks sender authorization before malformed request or selection values', async () => {
      await expect(
        invoke(
          'trash:move-many',
          makeEvent('https://untrusted.example'),
          null,
          null,
        ),
      ).rejects.toThrow('Unauthorized IPC sender');
      expectNoServiceCalls();
    });

    it.each(['audioplugins://app'])(
      'accepts the exact allowed main-frame origin %s',
      async (origin) => {
        await expect(invokeBatch(makeEvent(origin))).resolves.toBe(batchResult);
        expect(trash.moveMany).toHaveBeenCalledExactlyOnceWith(
          ids,
          expect.any(Function),
        );
      },
    );

    it.each([
      ['undefined', undefined],
      ['null', null],
      ['zero', 0],
      ['negative', -1],
      ['fractional', 1.5],
      ['unsafe integer', Number.MAX_SAFE_INTEGER + 1],
      ['NaN', Number.NaN],
      ['positive infinity', Number.POSITIVE_INFINITY],
      ['negative infinity', Number.NEGATIVE_INFINITY],
      ['string', '1'],
      ['boolean', true],
      ['object', {}],
      ['array', [1]],
    ])(
      'rejects a %s request ID before service access',
      async (_label, requestId) => {
        const event = makeEvent();
        // Bypass invokeBatch defaults so explicit undefined reaches the real handler.
        await expect(
          invoke('trash:move-many', event, requestId, ids),
        ).rejects.toThrow('Invalid request identifier');
        expectNoServiceCalls();
        expect(event.sender.send).not.toHaveBeenCalled();
      },
    );

    it('rejects an omitted request ID', async () => {
      await expect(invoke('trash:move-many', makeEvent())).rejects.toThrow(
        'Invalid request identifier',
      );
      expectNoServiceCalls();
    });

    it('checks request IDs before validating a malformed selection', async () => {
      await expect(
        invoke('trash:move-many', makeEvent(), undefined, null),
      ).rejects.toThrow('Invalid request identifier');
      expectNoServiceCalls();
    });

    it.each([1, Number.MAX_SAFE_INTEGER])(
      'accepts safe positive request ID %i',
      async (requestId) => {
        await expect(invokeBatch(makeEvent(), requestId)).resolves.toBe(
          batchResult,
        );
      },
    );
  });

  describe('selection validation and candidate resolution', () => {
    it.each([
      ['undefined selection', undefined],
      ['null selection', null],
      ['string selection', ids[0]],
      ['numeric selection', 1],
      ['boolean selection', false],
      ['array-like object', { 0: ids[0], length: 1 }],
      ['set', new Set(ids)],
      ['empty selection', []],
      ['1001 IDs, even when duplicated', Array<string>(1001).fill(ids[0])],
      ['empty ID', [ids[0], '']],
      ['4097-character ID', [ids[0], 'x'.repeat(4097)]],
      ['undefined ID', [ids[0], undefined]],
      ['null ID', [ids[0], null]],
      ['numeric ID', [ids[0], 42]],
      ['boolean ID', [ids[0], true]],
      ['object ID', [ids[0], { id: ids[1] }]],
      ['nested array ID', [ids[0], [ids[1]]]],
    ])(
      'rejects %s before any candidate lookup or confirmation',
      async (_label, selection) => {
        await expect(
          invoke('trash:move-many', makeEvent(), 1, selection),
        ).rejects.toThrow(invalidSelectionMessage);
        expectNoServiceCalls();
      },
    );

    it('rejects an omitted selection', async () => {
      await expect(invoke('trash:move-many', makeEvent(), 1)).rejects.toThrow(
        invalidSelectionMessage,
      );
      expectNoServiceCalls();
    });

    it('accepts a 4096-character identifier and still resolves it through the service', async () => {
      const id = 'x'.repeat(4096);
      const plugin = { ...plugins[0], id };
      trash.getCandidate.mockReturnValueOnce(plugin);

      await expect(invokeBatch(makeEvent(), 1, [id])).resolves.toBe(
        batchResult,
      );

      expect(trash.getCandidate).toHaveBeenCalledExactlyOnceWith(id);
      expect(trash.moveMany).toHaveBeenCalledExactlyOnceWith(
        [id],
        expect.any(Function),
      );
    });

    it('accepts 1000 requested IDs and deduplicates before lookup, count, and move', async () => {
      await invokeBatch(makeEvent(), 1, Array<string>(1000).fill(ids[0]));

      expect(trash.getCandidate).toHaveBeenCalledExactlyOnceWith(ids[0]);
      expect(dialog.showMessageBox.mock.calls[0][1].message).toBe(
        'Move 1 selected installation to internal Trash?',
      );
      expect(trash.moveMany).toHaveBeenCalledExactlyOnceWith(
        [ids[0]],
        expect.any(Function),
      );
    });

    it('resolves every unique requested ID in selection order before the single dialog and batch call', async () => {
      const selected = [ids[2], ids[0], ids[2], ids[1], ids[0]];
      const before = [...selected];
      const uniqueIds = [ids[2], ids[0], ids[1]];
      dialog.showMessageBox.mockImplementationOnce(async () => {
        expect(trash.getCandidate.mock.calls).toEqual(
          uniqueIds.map((id) => [id]),
        );
        expectNoMutations();
        return { response: 1 };
      });

      await expect(invokeBatch(makeEvent(), 1, selected)).resolves.toBe(
        batchResult,
      );

      expect(selected).toEqual(before);
      expect(dialog.showMessageBox).toHaveBeenCalledTimes(1);
      expect(
        trash.getCandidate.mock.invocationCallOrder.every(
          (order) => order < dialog.showMessageBox.mock.invocationCallOrder[0],
        ),
      ).toBe(true);
      expect(dialog.showMessageBox.mock.invocationCallOrder[0]).toBeLessThan(
        trash.moveMany.mock.invocationCallOrder[0],
      );
      expect(trash.moveMany).toHaveBeenCalledExactlyOnceWith(
        uniqueIds,
        expect.any(Function),
      );
    });

    it.each([0, 1, 2])(
      'rejects an unknown ID at position %i without confirmation or even a partial move',
      async (position) => {
        const selected = [...ids];
        selected[position] = 'unregistered-plugin-id';
        const error = new Error('Scan this plugin again before moving it.');
        trash.getCandidate.mockImplementation((id) => {
          if (id === selected[position]) throw error;
          return plugins.find((plugin) => plugin.id === id)!;
        });

        await expect(invokeBatch(makeEvent(), 1, selected)).rejects.toBe(error);

        expect(trash.getCandidate.mock.calls).toEqual(
          selected.slice(0, position + 1).map((id) => [id]),
        );
        expect(dialog.showMessageBox).not.toHaveBeenCalled();
        expect(BrowserWindow.fromWebContents).not.toHaveBeenCalled();
        expect(trash.list).not.toHaveBeenCalled();
        expectNoMutations();
      },
    );
  });

  describe('native confirmation and reversible-only batch execution', () => {
    it('defaults to Cancel and makes no mutations when cancelled', async () => {
      const event = makeEvent();
      dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });

      await expect(invokeBatch(event)).resolves.toBeNull();

      expect(BrowserWindow.fromWebContents).toHaveBeenCalledExactlyOnceWith(
        event.sender,
      );
      expect(dialog.showMessageBox).toHaveBeenCalledExactlyOnceWith(
        window,
        expect.objectContaining({
          type: 'warning',
          buttons: ['Cancel', 'Move selected to Trash'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        }),
      );
      expect(trash.getCandidate.mock.calls).toEqual(ids.map((id) => [id]));
      expectNoMutations();
      expect(event.sender.send).not.toHaveBeenCalled();
    });

    it.each([-1, 2, undefined])(
      'does not interpret response %s as approval',
      async (response) => {
        dialog.showMessageBox.mockResolvedValueOnce({ response });
        await expect(invokeBatch()).resolves.toBeNull();
        expectNoMutations();
      },
    );

    it.each([1, 2, 12, 13, 15])(
      'shows exact names, formats, and paths for %i selections with a 12-item display limit',
      async (count) => {
        const selected = Array.from({ length: count }, (_unused, index) => {
          const base = plugins[index % plugins.length];
          return {
            ...base,
            id: `selection-${index + 1}`,
            name: `Selected ${String(index + 1).padStart(2, '0')} — ${base.name}`,
            path: `/batch-ipc-fixtures/exact paths/Selected-${String(index + 1).padStart(2, '0')}.bundle`,
          };
        });
        trash.getCandidate.mockImplementation((id) =>
          selected.find((plugin) => plugin.id === id)!,
        );

        await invokeBatch(
          makeEvent(),
          1,
          selected.map((plugin) => plugin.id),
        );

        const listed = selected
          .slice(0, 12)
          .map((plugin) => `${plugin.name} (${plugin.format})\n${plugin.path}`)
          .join('\n\n');
        const remainder =
          count > 12
            ? `\n\n…and ${count - 12} more selected installations.`
            : '';
        expect(dialog.showMessageBox).toHaveBeenCalledExactlyOnceWith(window, {
          type: 'warning',
          message: `Move ${count} selected installation${count === 1 ? '' : 's'} to internal Trash?`,
          detail: `Close your DAW and all audio applications first.\n\n${listed}${remainder}\n\nOnly these selected bundles are moved. Other formats, external presets and licenses are untouched. They remain restorable until you separately empty Trash. Nothing is permanently deleted by this action.\n\nIf a bundle cannot be moved, the others will still be processed and each failure will be listed.`,
          buttons: ['Cancel', 'Move selected to Trash'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        const detail: string = dialog.showMessageBox.mock.calls[0][1].detail;
        for (const plugin of selected.slice(12)) {
          expect(detail).not.toContain(plugin.name);
          expect(detail).not.toContain(plugin.path);
        }
        if (count <= 12)
          expect(detail).not.toContain('more selected installations');
        expect(trash.getCandidate.mock.calls).toEqual(
          selected.map((plugin) => [plugin.id]),
        );
        expect(trash.moveMany).toHaveBeenCalledExactlyOnceWith(
          selected.map((plugin) => plugin.id),
          expect.any(Function),
        );
      },
    );

    it('performs only one reversible moveMany, never single moves, restore, or permanent emptying', async () => {
      await invokeBatch();

      expect(trash.moveMany).toHaveBeenCalledExactlyOnceWith(
        ids,
        expect.any(Function),
      );
      expect(trash.move).not.toHaveBeenCalled();
      expect(trash.restore).not.toHaveBeenCalled();
      expect(trash.empty).not.toHaveBeenCalled();
      expect(trash.list).not.toHaveBeenCalled();
      expect(trash.registerInventory).not.toHaveBeenCalled();
      expect(scanInstalledPlugins).not.toHaveBeenCalled();
      const options = dialog.showMessageBox.mock.calls[0][1];
      expect(options.detail).toContain(
        'remain restorable until you separately empty Trash',
      );
      expect(options.detail).toContain(
        'Nothing is permanently deleted by this action.',
      );
      expect(options.message).not.toContain('Permanently delete');
      expect(options.detail).not.toContain('This cannot be undone.');
      expect(options.buttons).not.toContain('Delete permanently');
    });

    it('refuses to move when the requesting application window is unavailable', async () => {
      BrowserWindow.fromWebContents.mockReturnValueOnce(null);
      await expect(invokeBatch()).rejects.toThrow(
        'The application window is no longer available.',
      );
      expect(dialog.showMessageBox).not.toHaveBeenCalled();
      expectNoMutations();
    });
  });

  describe('batch result and progress', () => {
    it.each([
      'partial success',
      'refresh failure',
      'all moves failed',
    ] as const)(
      'passes through %s including summary, moved, failures, and refreshError unchanged',
      async (kind) => {
        const result: TrashBatchResult = {
          summary:
            kind === 'refresh failure'
              ? null
              : {
                  entries: [],
                  warnings: ['Unverified stored item preserved.'],
                },
          moved: kind === 'all moves failed' ? [] : [plugins[0]],
          failures: plugins
            .slice(kind === 'all moves failed' ? 0 : 1)
            .map((plugin) => ({
              id: plugin.id,
              name: plugin.name,
              error: `Injected refusal for ${plugin.format}`,
            })),
          refreshError:
            kind === 'refresh failure'
              ? 'Unable to refresh internal Trash.'
              : null,
        };
        const before = structuredClone(result);
        trash.moveMany.mockResolvedValueOnce(result);

        await expect(invokeBatch()).resolves.toBe(result);

        expect(result).toEqual(before);
        expect(trash.moveMany).toHaveBeenCalledExactlyOnceWith(
          ids,
          expect.any(Function),
        );
        expect(dialog.showMessageBox).toHaveBeenCalledTimes(1);
        expect(trash.move).not.toHaveBeenCalled();
        expect(trash.empty).not.toHaveBeenCalled();
        expect(trash.list).not.toHaveBeenCalled();
      },
    );

    it('sends progress only to the requesting sender with the exact request ID, even across later requests', async () => {
      const first = makeEvent();
      const second = makeEvent();
      const unrelated = makeEvent();
      const complete: TrashProgress = {
        phase: 'complete',
        completed: 3,
        total: 3,
        currentName: null,
      };
      trash.moveMany.mockImplementation(async (_ids, onProgress) => {
        onProgress?.(progress);
        onProgress?.(complete);
        return batchResult;
      });

      await invokeBatch(first, 41);
      expect(second.sender.send).not.toHaveBeenCalled();
      await invokeBatch(second, 42);
      // A retained callback must not pick up a newer request's ID or sender.
      trash.moveMany.mock.calls[0][1]?.(progress);

      expect(first.sender.send.mock.calls).toEqual([
        ['trash:progress', { requestId: 41, progress }],
        ['trash:progress', { requestId: 41, progress: complete }],
        ['trash:progress', { requestId: 41, progress }],
      ]);
      expect(second.sender.send.mock.calls).toEqual([
        ['trash:progress', { requestId: 42, progress }],
        ['trash:progress', { requestId: 42, progress: complete }],
      ]);
      expect(unrelated.sender.send).not.toHaveBeenCalled();
      expect(first.sender.isDestroyed).toHaveBeenCalledTimes(4);
      expect(second.sender.isDestroyed).toHaveBeenCalledTimes(3);
    });

    it.each([true, false])(
      'checks destruction after authorization for every progress update (destroyed before first update: %s)',
      async (initiallyDestroyed) => {
        const event = makeEvent();
        event.sender.isDestroyed
          .mockReturnValueOnce(false)
          .mockReturnValue(initiallyDestroyed);
        trash.moveMany.mockImplementation(async (_ids, onProgress) => {
          onProgress?.(progress);
          event.sender.isDestroyed.mockReturnValue(true);
          onProgress?.({ ...progress, completed: 2 });
          return batchResult;
        });

        await expect(invokeBatch(event, 99)).resolves.toBe(batchResult);

        expect(event.sender.isDestroyed).toHaveBeenCalledTimes(3);
        if (initiallyDestroyed)
          expect(event.sender.send).not.toHaveBeenCalled();
        else
          expect(event.sender.send).toHaveBeenCalledExactlyOnceWith(
            'trash:progress',
            { requestId: 99, progress },
          );
      },
    );
  });

  describe('shared operation lock', () => {
    it.each(['confirmation', 'batch service'] as const)(
      'blocks every other scan and mutation while %s is pending, then unlocks',
      async (phase) => {
        const confirmation = holdConfirmation();
        const started = deferred<void>();
        const result = deferred<TrashBatchResult>();
        if (phase === 'batch service') {
          trash.moveMany.mockImplementationOnce(() => {
            started.resolve();
            return result.promise;
          });
        }
        const operation = invokeBatch();
        await confirmation.shown;
        if (phase === 'batch service') {
          confirmation.resolve({ response: 1 });
          await started.promise;
        }
        const before = serviceCallCounts();

        for (const contender of operationChannels) {
          await expect(invokeOperation(contender, 2)).rejects.toThrow(
            busyMessage,
          );
        }

        expect(serviceCallCounts()).toEqual(before);
        expect(dialog.showMessageBox).toHaveBeenCalledTimes(1);
        if (phase === 'confirmation') {
          expectNoMutations();
          confirmation.resolve({ response: 0 });
          await expect(operation).resolves.toBeNull();
        } else {
          result.resolve(batchResult);
          await expect(operation).resolves.toBe(batchResult);
        }
        await expect(invokeOperation('inventory:scan', 3)).resolves.toBe(
          inventory,
        );
        await expect(invokeBatch(makeEvent(), 4)).resolves.toBe(batchResult);
      },
    );

    it.each([
      'inventory:scan',
      'trash:move',
      'trash:restore',
      'trash:empty',
    ] as const)(
      'refuses a batch while %s holds the shared lock',
      async (channel) => {
        const scanStarted = deferred<void>();
        const scanResult = deferred<InventorySummary>();
        const confirmation =
          channel === 'inventory:scan' ? null : holdConfirmation();
        if (channel === 'inventory:scan') {
          scanInstalledPlugins.mockImplementationOnce(() => {
            scanStarted.resolve();
            return scanResult.promise;
          });
        }
        const operation = invokeOperation(channel, 1);
        await (confirmation ? confirmation.shown : scanStarted.promise);
        const before = serviceCallCounts();

        await expect(invokeBatch(makeEvent(), 2)).rejects.toThrow(busyMessage);

        expect(serviceCallCounts()).toEqual(before);
        expect(trash.moveMany).not.toHaveBeenCalled();
        if (confirmation) {
          confirmation.resolve({ response: 0 });
          await expect(operation).resolves.toBeNull();
        } else {
          scanResult.resolve(inventory);
          await expect(operation).resolves.toBe(inventory);
        }
        await expect(invokeBatch(makeEvent(), 3)).resolves.toBe(batchResult);
      },
    );

    it.each([
      'candidate lookup',
      'window lookup',
      'confirmation',
      'batch service',
    ] as const)(
      'releases the lock after a %s rejection and permits another scan and batch',
      async (stage) => {
        const error = new Error(`Injected ${stage} failure`);
        if (stage === 'candidate lookup')
          trash.getCandidate.mockImplementationOnce(() => {
            throw error;
          });
        if (stage === 'window lookup')
          BrowserWindow.fromWebContents.mockImplementationOnce(() => {
            throw error;
          });
        if (stage === 'confirmation')
          dialog.showMessageBox.mockRejectedValueOnce(error);
        if (stage === 'batch service')
          trash.moveMany.mockRejectedValueOnce(error);

        await expect(invokeBatch()).rejects.toBe(error);

        if (stage !== 'batch service') expectNoMutations();
        await expect(invokeOperation('inventory:scan', 2)).resolves.toBe(
          inventory,
        );
        await expect(invokeBatch(makeEvent(), 3)).resolves.toBe(batchResult);
      },
    );
  });
});
