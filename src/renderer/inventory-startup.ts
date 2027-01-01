import type { InventorySummary } from '../shared/plugin';

export async function restoreThenRefreshInventory(hooks: {
  load(): Promise<InventorySummary | null>;
  restore(saved: InventorySummary | null): void;
  afterRestore?(): Promise<void>;
  refresh(): Promise<void>;
}): Promise<void> {
  let saved: InventorySummary | null = null;
  try {
    saved = await hooks.load();
  } catch {
    /* History is optional. */
  }
  hooks.restore(saved);
  // Let the already-available inventory paint before new filesystem work starts.
  await hooks.afterRestore?.();
  await hooks.refresh();
}
