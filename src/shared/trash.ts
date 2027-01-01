import type { PluginInstallation } from './plugin';

export interface TrashEntry {
  id: string;
  plugin: PluginInstallation;
  trashedAt: string;
  status: 'stored' | 'attention' | 'deleting';
  canRestore: boolean;
  issue: string | null;
}

export interface TrashSummary {
  entries: TrashEntry[];
  warnings: string[];
}

export interface TrashProgress {
  phase:
    | 'preparing'
    | 'authorizing'
    | 'moving'
    | 'restoring'
    | 'deleting'
    | 'complete';
  completed: number;
  total: number;
  currentName: string | null;
}

export interface TrashMutationResult {
  summary: TrashSummary;
  plugin: PluginInstallation | null;
}

export interface TrashBatchResult {
  // Completed moves are reported even if refreshing the vault listing fails.
  summary: TrashSummary | null;
  moved: PluginInstallation[];
  failures: { id: string; name: string; error: string }[];
  refreshError: string | null;
}

export interface TrashProgressEvent {
  requestId: number;
  progress: TrashProgress;
}
