import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  protocol,
  session,
} from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import started from 'electron-squirrel-startup';
import { scanInstalledPlugins, scanRoots } from './main/inventory/scanner';
import { readBundleIcon } from './main/inventory/bundle-icon';
import { scanRootInWorker } from './main/inventory/scan-worker';
import { InventorySession } from './main/inventory/inventory-session';
import { PluginTrash } from './main/trash/plugin-trash';
import { MacOSPrivilegedOperations } from './main/trash/privileged-operations';
import { loadInterface } from './main/window-loading';
import {
  configureApplicationIdentity,
  createApplicationMenu,
} from './main/application-branding';
import { APPLICATION_NAME } from './shared/application-name';
import {
  isTrustedRenderer,
  rendererDocumentUrl,
  RENDERER_SCHEME,
  trustRenderer,
} from './main/security/renderer-policy';
import { createRendererHandler } from './main/security/renderer-protocol';
import type {
  TrashBatchResult,
  TrashProgress,
  TrashMutationResult,
} from './shared/trash';

if (started) app.quit();
configureApplicationIdentity(app);
if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => {
  const window = BrowserWindow.getAllWindows()[0];
  if (window?.isMinimized()) window.restore();
  window?.show();
  window?.focus();
});

const privilegedOperations =
  process.platform === 'darwin' &&
  typeof AUDIOPLUGINS_PRIVILEGED_HELPER_BASE64 !== 'undefined' &&
  AUDIOPLUGINS_PRIVILEGED_HELPER_BASE64
    ? new MacOSPrivilegedOperations(AUDIOPLUGINS_PRIVILEGED_HELPER_BASE64)
    : undefined;
const trash = new PluginTrash(
  path.join(app.getPath('userData'), 'PluginTrash'),
  scanRoots,
  ...(privilegedOperations ? ([privilegedOperations] as const) : []),
);
const inventorySession = new InventorySession(
  app.getPath('userData'),
  scanRoots,
);
let operationBusy = false;

async function updateSavedInventory(
  action: () => Promise<void>,
): Promise<void> {
  try {
    await action();
  } catch {
    // A completed filesystem mutation must never be reported as failed because
    // its optional display cache could not be updated.
    await inventorySession.invalidate().catch(() => undefined);
  }
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: RENDERER_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
]);

function authorize(
  event: Electron.IpcMainInvokeEvent,
  ...request: [unknown?]
): void {
  if (!isTrustedRenderer(event)) throw new Error('Unauthorized IPC sender');
  const [requestId] = request;
  if (
    request.length > 0 &&
    (typeof requestId !== 'number' ||
      !Number.isSafeInteger(requestId) ||
      requestId <= 0)
  )
    throw new Error('Invalid request identifier');
}

async function withOperation<T>(action: () => Promise<T>): Promise<T> {
  if (operationBusy)
    throw new Error(
      'A scan or file operation is already running. Wait for it to finish.',
    );
  operationBusy = true;
  try {
    return await action();
  } finally {
    operationBusy = false;
  }
}

async function confirmOperation(
  event: Electron.IpcMainInvokeEvent,
  message: string,
  detail: string,
  action: string,
): Promise<boolean> {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window)
    throw new Error('The application window is no longer available.');
  const result = await dialog.showMessageBox(window, {
    type: 'warning',
    message,
    detail: privilegedOperations
      ? `${detail}\n\nIf normal permissions are insufficient, macOS may ask for administrator authorization for this operation. Enter credentials only in the macOS system dialog, or cancel there.`
      : detail,
    buttons: ['Cancel', action],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  return result.response === 1;
}

function createWindow(): void {
  const documentUrl = rendererDocumentUrl(
    app.isPackaged,
    typeof MAIN_WINDOW_VITE_DEV_SERVER_URL === 'undefined'
      ? undefined
      : MAIN_WINDOW_VITE_DEV_SERVER_URL,
  );
  const mainWindow = new BrowserWindow({
    title: APPLICATION_NAME,
    width: 1120,
    height: 720,
    minWidth: 760,
    minHeight: 560,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 16 },
    backgroundColor: '#ffffff',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  trustRenderer(mainWindow.webContents, documentUrl);
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, navigationUrl) => {
    if ((event.url ?? navigationUrl) !== documentUrl) event.preventDefault();
  });
  mainWindow.webContents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame || event.url !== documentUrl) event.preventDefault();
  });
  mainWindow.webContents.on('will-redirect', (event) => {
    if (!event.isMainFrame || event.url !== documentUrl) event.preventDefault();
  });
  mainWindow.webContents.on('will-attach-webview', (event) =>
    event.preventDefault(),
  );

  loadInterface(
    mainWindow,
    () => mainWindow.loadURL(documentUrl),
    async (problem, detail) => {
      console.error(`Interface ${problem} failure:`, detail);
      const result = await dialog.showMessageBox(mainWindow, {
        type: 'error',
        message:
          problem === 'renderer'
            ? 'The interface stopped responding.'
            : 'The interface could not be loaded.',
        detail: `${problem === 'renderer' ? 'The interface process stopped.' : 'The local interface document is unavailable. Check that the development server is running.'}\n\n${detail}\n\nReloading does not retry plugin file operations. If a move was underway, check internal Trash before trying it again.`,
        buttons: ['Close window', 'Reload interface'],
        defaultId: 1,
        cancelId: 0,
        noLink: true,
      });
      if (result.response !== 1 && !mainWindow.isDestroyed())
        mainWindow.close();
      return result.response === 1;
    },
  );
}

ipcMain.handle('inventory:scan', async (event, requestId: unknown) => {
  authorize(event, requestId);
  return withOperation(async () => {
    const inventory = await scanInstalledPlugins({
      readIcon: readBundleIcon,
      scanRoot: (options) =>
        scanRootInWorker(path.join(__dirname, 'inventory-worker.cjs'), options),
      onProgress: (progress) => {
        if (!event.sender.isDestroyed())
          event.sender.send('inventory:progress', { requestId, progress });
      },
    });
    await trash.registerInventory(inventory.installations);
    return inventorySession.recordScan(inventory);
  });
});

ipcMain.handle('inventory:load-session', async (event) => {
  authorize(event);
  // Loading history is display-only: do not register cached inode candidates.
  return withOperation(() => inventorySession.load());
});

ipcMain.handle('trash:list', async (event) => {
  authorize(event);
  return trash.list();
});

ipcMain.handle(
  'trash:move-many',
  async (
    event,
    requestId: unknown,
    ids: unknown,
  ): Promise<TrashBatchResult | null> => {
    authorize(event, requestId);
    if (
      !Array.isArray(ids) ||
      ids.length === 0 ||
      ids.length > 1000 ||
      ids.some((id) => typeof id !== 'string' || !id || id.length > 4096)
    )
      throw new Error('Select between 1 and 1000 valid plugin identifiers.');
    return withOperation(async () => {
      const uniqueIds = [...new Set(ids as string[])];
      // Resolve every requested ID against main-process inventory BEFORE showing
      // confirmation. Unknown IDs never become arbitrary filesystem operations.
      const plugins = uniqueIds.map((id) => trash.getCandidate(id));
      const listed = plugins
        .slice(0, 12)
        .map((plugin) => `${plugin.name} (${plugin.format})\n${plugin.path}`)
        .join('\n\n');
      const more =
        plugins.length > 12
          ? `\n\n…and ${plugins.length - 12} more selected installations.`
          : '';
      if (
        !(await confirmOperation(
          event,
          `Move ${plugins.length} selected installation${plugins.length === 1 ? '' : 's'} to internal Trash?`,
          `Close your DAW and all audio applications first.\n\n${listed}${more}\n\nOnly these selected bundles are moved. Other formats, external presets and licenses are untouched. They remain restorable until you separately empty Trash. Nothing is permanently deleted by this action.\n\nIf a bundle cannot be moved, the others will still be processed and each failure will be listed.`,
          'Move selected to Trash',
        ))
      )
        return null;
      let result;
      try {
        result = await trash.moveMany(uniqueIds, (progress) => {
          if (!event.sender.isDestroyed())
            event.sender.send('trash:progress', { requestId, progress });
        });
      } catch (error) {
        await inventorySession.invalidate().catch(() => undefined);
        throw error;
      }
      await updateSavedInventory(() =>
        inventorySession.remove(result.moved.map((plugin) => plugin.id)),
      );
      return result;
    });
  },
);

for (const channel of ['trash:move', 'trash:restore', 'trash:empty'] as const) {
  ipcMain.handle(
    channel,
    async (
      event,
      requestId: unknown,
      id: unknown,
    ): Promise<TrashMutationResult | null> => {
      authorize(event, requestId);
      if (
        channel !== 'trash:empty' &&
        (typeof id !== 'string' || id.length > 4096)
      )
        throw new Error('Invalid plugin identifier');
      return withOperation(async () => {
        const progress = (update: TrashProgress) => {
          if (!event.sender.isDestroyed())
            event.sender.send('trash:progress', {
              requestId,
              progress: update,
            });
        };
        if (channel === 'trash:move') {
          const plugin = trash.getCandidate(id as string);
          if (
            !(await confirmOperation(
              event,
              `Move “${plugin.name}” to internal Trash?`,
              `Close your DAW and all audio applications first.\n\nOnly this ${plugin.format} installation will be moved:\n${plugin.path}\n\nPresets, licenses and other formats are not removed. You can restore the bundle to this exact location until Trash is emptied.`,
              'Move to Trash',
            ))
          )
            return null;
          let summary;
          try {
            summary = await trash.move(id as string, progress);
          } catch (error) {
            // The service may fail during its final refresh after a rename.
            await inventorySession.invalidate();
            throw error;
          }
          await updateSavedInventory(() =>
            inventorySession.remove([plugin.id]),
          );
          return { summary, plugin };
        }
        const summary = await trash.list();
        if (channel === 'trash:restore') {
          const entry = summary.entries.find((item) => item.id === id);
          if (!entry?.canRestore)
            throw new Error(
              'This item cannot be restored. Refresh Trash for details.',
            );
          if (
            !(await confirmOperation(
              event,
              `Restore “${entry.plugin.name}”?`,
              `Close your audio applications first. The bundle will be moved back to:\n${entry.plugin.path}\n\nAn existing installation will never be overwritten.`,
              'Restore plugin',
            ))
          )
            return null;
          let result;
          try {
            result = await trash.restore(id as string, progress);
          } catch (error) {
            await inventorySession.invalidate();
            throw error;
          }
          await updateSavedInventory(() =>
            inventorySession.restore(result.plugin),
          );
          return result;
        }
        const ids = summary.entries
          .filter((entry) => entry.status !== 'attention')
          .map((entry) => entry.id);
        if (!ids.length) return { summary, plugin: null };
        if (
          !(await confirmOperation(
            event,
            `Permanently delete ${ids.length} bundle${ids.length === 1 ? '' : 's'}?`,
            `This permanently deletes the verified bundles currently held in internal Trash.\n\nThis cannot be undone. They will NOT be moved to the macOS Trash. Reinstallation would require the original vendor installer.\n\nItems that cannot be verified are preserved.`,
            'Delete permanently',
          ))
        )
          return null;
        return { summary: await trash.empty(ids, progress), plugin: null };
      });
    },
  );
}

app.enableSandbox();

app.whenReady().then(async () => {
  // Inventory needs no browser device, location, notification or file-picker grants.
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.setPermissionRequestHandler(
    (_contents, _permission, callback) => callback(false),
  );
  protocol.handle(
    RENDERER_SCHEME,
    createRendererHandler(
      path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}`),
    ),
  );
  await fs.mkdir(app.getPath('userData'), { recursive: true });
  app.setAboutPanelOptions({
    applicationName: APPLICATION_NAME,
    applicationVersion: app.getVersion(),
  });
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(createApplicationMenu(process.platform)),
  );
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
