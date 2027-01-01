import type {
  TrashBatchResult,
  TrashMutationResult,
  TrashProgress,
  TrashSummary,
} from './trash';

export type PluginFormat =
  | 'AU'
  | 'VST2'
  | 'VST3'
  | 'MAS'
  | 'AAX'
  | 'CLAP'
  | 'RTAS'
  | 'TDM'
  | 'Unknown';

export type Architecture =
  | 'Apple Silicon'
  | 'Intel'
  | 'Universal'
  | 'Legacy'
  | 'Unknown';
export type PluginScope =
  | 'User'
  | 'System'
  | 'Application'
  | 'Network'
  | 'Custom';

export interface PluginInstallation {
  id: string;
  name: string;
  format: PluginFormat;
  scope: PluginScope;
  path: string;
  version: string | null;
  vendor: string | null;
  bundleIdentifier: string | null;
  architecture: Architecture;
  apparentSizeBytes: number;
  signed: boolean | null;
  confidence: 'high' | 'medium' | 'low';
  state: 'installed' | 'disabled';
  // Normalized, bounded PNG thumbnail; absent when no usable icon is declared.
  iconDataUrl?: string | null;
  // Filesystem bundle birth time, indicative only, not a verified install date.
  addedAt?: string | null;
}

export interface InventorySummary {
  scannedRoots: string[];
  installations: PluginInstallation[];
  warnings: string[];
  scannedAt?: string;
  fromCache?: boolean;
  cacheWarning?: string;
}

export interface InventoryScanProgress {
  phase: 'discovering' | 'metadata' | 'icon' | 'size' | 'complete';
  completedRoots: number;
  totalRoots: number;
  completedPlugins: number;
  // Unknown until all standard folders have been enumerated.
  totalPlugins: number | null;
  currentPath: string | null;
  currentFormat: PluginFormat | null;
}

export interface InventoryProgressEvent {
  requestId: number;
  progress: InventoryScanProgress;
}

export interface PluginManagerAPI {
  loadInventorySession(): Promise<InventorySummary | null>;
  scanInventory(
    onProgress?: (progress: InventoryScanProgress) => void,
  ): Promise<InventorySummary>;
  listTrash(): Promise<TrashSummary>;
  moveToTrash(
    id: string,
    onProgress?: (progress: TrashProgress) => void,
  ): Promise<TrashMutationResult | null>;
  moveManyToTrash(
    ids: string[],
    onProgress?: (progress: TrashProgress) => void,
  ): Promise<TrashBatchResult | null>;
  restoreFromTrash(
    id: string,
    onProgress?: (progress: TrashProgress) => void,
  ): Promise<TrashMutationResult | null>;
  emptyTrash(
    onProgress?: (progress: TrashProgress) => void,
  ): Promise<TrashMutationResult | null>;
}
