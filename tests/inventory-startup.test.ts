import { describe, expect, it, vi } from 'vitest';
import { restoreThenRefreshInventory } from '../src/renderer/inventory-startup';
import type { InventorySummary } from '../src/shared/plugin';

const saved: InventorySummary = {
  installations: [],
  scannedRoots: [],
  warnings: [],
  fromCache: true,
  scannedAt: '2026-12-31T12:00:00.000Z',
};

describe('startup inventory refresh ordering', () => {
  it('displays the saved session and yields to paint before starting exactly one refresh', async () => {
    const calls: string[] = [];
    const load = vi.fn(async () => {
      calls.push('load');
      return saved;
    });
    const restore = vi.fn(() => {
      calls.push('restore');
    });
    const afterRestore = vi.fn(async () => {
      calls.push('paint');
    });
    const refresh = vi.fn(async () => {
      calls.push('refresh');
    });
    await restoreThenRefreshInventory({ load, restore, afterRestore, refresh });
    expect(restore).toHaveBeenCalledExactlyOnceWith(saved);
    expect(refresh).toHaveBeenCalledExactlyOnceWith();
    expect(calls).toEqual(['load', 'restore', 'paint', 'refresh']);
  });

  it.each(['missing', 'unreadable'] as const)(
    'still refreshes when the cache is %s',
    async (mode) => {
      const load = vi.fn(async () => {
        if (mode === 'unreadable') throw new Error('Cache unavailable');
        return null;
      });
      const restore = vi.fn();
      const refresh = vi.fn(async () => {});
      await restoreThenRefreshInventory({ load, restore, refresh });
      expect(restore).toHaveBeenCalledExactlyOnceWith(null);
      expect(refresh).toHaveBeenCalledExactlyOnceWith();
    },
  );

  it('never removes restored data if the refresh fails and never retries automatically', async () => {
    const restore = vi.fn();
    const refresh = vi.fn(async () => {
      throw new Error('Scan unavailable');
    });
    await expect(
      restoreThenRefreshInventory({
        load: async () => saved,
        restore,
        refresh,
      }),
    ).rejects.toThrow('Scan unavailable');
    expect(restore).toHaveBeenCalledExactlyOnceWith(saved);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
