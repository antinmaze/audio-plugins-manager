// oxlint-disable eslint-plugin-unicorn/no-empty-file
// See the Electron documentation for details on how to use preload scripts:
// https://www.electronjs.org/docs/latest/tutorial/process-model#preload-scripts

import { contextBridge, ipcRenderer } from 'electron';
import type {
  InventoryProgressEvent,
  InventorySummary,
  PluginManagerAPI,
} from './shared/plugin';
import type {
  TrashProgressEvent,
  TrashProgress,
  TrashMutationResult,
  TrashBatchResult,
} from './shared/trash';

let nextRequestId = 0;

async function mutateTrash<T = TrashMutationResult>(
  channel: string,
  id: string | string[] | null,
  onProgress?: (progress: TrashProgress) => void,
): Promise<T | null> {
  const requestId = ++nextRequestId;
  const listener = (
    _event: Electron.IpcRendererEvent,
    update: TrashProgressEvent,
  ) => {
    if (update.requestId === requestId) onProgress?.(update.progress);
  };
  ipcRenderer.on('trash:progress', listener);
  try {
    return await ipcRenderer.invoke(channel, requestId, id);
  } finally {
    ipcRenderer.removeListener('trash:progress', listener);
  }
}

const api: PluginManagerAPI = {
  loadInventorySession: () => ipcRenderer.invoke('inventory:load-session'),
  scanInventory: async (onProgress) => {
    const requestId = ++nextRequestId;
    const listener = (
      _event: Electron.IpcRendererEvent,
      update: InventoryProgressEvent,
    ) => {
      if (update.requestId === requestId) onProgress?.(update.progress);
    };

    // Subscribe before invoking so even the first discovery event is delivered.
    ipcRenderer.on('inventory:progress', listener);
    try {
      return (await ipcRenderer.invoke(
        'inventory:scan',
        requestId,
      )) as InventorySummary;
    } finally {
      ipcRenderer.removeListener('inventory:progress', listener);
    }
  },
  listTrash: () => ipcRenderer.invoke('trash:list'),
  moveToTrash: (id, onProgress) => mutateTrash('trash:move', id, onProgress),
  moveManyToTrash: (ids, onProgress) =>
    mutateTrash<TrashBatchResult>('trash:move-many', ids, onProgress),
  restoreFromTrash: (id, onProgress) =>
    mutateTrash('trash:restore', id, onProgress),
  emptyTrash: (onProgress) => mutateTrash('trash:empty', null, onProgress),
};

contextBridge.exposeInMainWorld('pluginManager', api);
