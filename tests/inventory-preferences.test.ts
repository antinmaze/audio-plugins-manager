import { describe, expect, it } from 'vitest';
import {
  loadInventoryPreferences,
  saveInventoryPreferences,
} from '../src/renderer/inventory-preferences';
import type { InventoryFilters } from '../src/renderer/inventory-view';

const key = 'audioplugins.inventory-view.v1';
const defaults: InventoryFilters = {
  search: '',
  format: 'all',
  scope: 'all',
  sort: 'name',
  direction: 'ascending',
};
const custom: InventoryFilters = {
  search: ' Room & Studio ',
  format: 'VST3',
  scope: 'User',
  sort: 'addedAt',
  direction: 'descending',
  dateAdded: 'custom',
  addedFrom: '2024-02-29',
  addedTo: '2026-12-31',
};

function memoryStorage(initial?: string) {
  const entries = new Map<string, string>(
    initial === undefined ? [] : [[key, initial]],
  );
  return {
    getItem(name: string): string | null {
      return entries.get(name) ?? null;
    },
    setItem(name: string, value: string): void {
      entries.set(name, value);
    },
    entries,
  };
}

function saved(filters: unknown, version: unknown = 1): string {
  return JSON.stringify({ version, filters });
}

describe('inventory preferences', () => {
  it('returns null when no preferences have been saved', () => {
    expect(loadInventoryPreferences(memoryStorage())).toBeNull();
  });

  it('uses the versioned key and round-trips valid default filters', () => {
    const storage = memoryStorage();
    storage.setItem('unrelated', 'leave this alone');

    expect(saveInventoryPreferences(storage, defaults)).toBeUndefined();

    expect(storage.entries.size).toBe(2);
    expect(storage.getItem('unrelated')).toBe('leave this alone');
    expect(JSON.parse(storage.getItem(key)!)).toEqual({
      version: 1,
      filters: defaults,
    });
    expect(loadInventoryPreferences(storage)).toEqual(defaults);
  });

  it('round-trips the renderer defaults with empty date endpoints', () => {
    const filters: InventoryFilters = {
      ...defaults,
      dateAdded: 'all',
      addedFrom: '',
      addedTo: '',
    };
    const storage = memoryStorage();
    saveInventoryPreferences(storage, filters);
    expect(loadInventoryPreferences(storage)).toEqual(filters);
  });

  it('round-trips all view fields without changing the caller or search text', () => {
    const storage = memoryStorage();
    const filters = Object.freeze({ ...custom });
    saveInventoryPreferences(storage, filters);

    const loaded = loadInventoryPreferences(storage);
    expect(loaded).toEqual(custom);
    expect(loaded).not.toBe(filters);
    expect(filters).toEqual(custom);
  });

  it.each(['all', 'AU', 'VST2', 'VST3', 'AAX', 'CLAP'] as const)(
    'accepts enabled format %s',
    (format) => {
      const filters = { ...defaults, format };
      expect(loadInventoryPreferences(memoryStorage(saved(filters)))).toEqual(
        filters,
      );
    },
  );

  it.each(['all', 'System', 'User'] as const)('accepts scope %s', (scope) => {
    const filters = { ...defaults, scope };
    expect(loadInventoryPreferences(memoryStorage(saved(filters)))).toEqual(
      filters,
    );
  });

  it.each([
    'name',
    'format',
    'version',
    'architecture',
    'apparentSizeBytes',
    'addedAt',
  ] as const)('accepts sort column %s', (sort) => {
    const filters = { ...defaults, sort };
    expect(loadInventoryPreferences(memoryStorage(saved(filters)))).toEqual(
      filters,
    );
  });

  it.each(['ascending', 'descending'] as const)(
    'accepts direction %s',
    (direction) => {
      const filters = { ...defaults, direction };
      expect(loadInventoryPreferences(memoryStorage(saved(filters)))).toEqual(
        filters,
      );
    },
  );

  it.each(['all', '7', '30', '90', '365', 'custom', 'unknown'] as const)(
    'accepts date filter %s',
    (dateAdded) => {
      const filters = { ...defaults, dateAdded };
      expect(loadInventoryPreferences(memoryStorage(saved(filters)))).toEqual(
        filters,
      );
    },
  );

  it('accepts a search of exactly 512 characters without truncation', () => {
    const filters = { ...defaults, search: 'x'.repeat(512) };
    const storage = memoryStorage();
    saveInventoryPreferences(storage, filters);
    expect(loadInventoryPreferences(storage)).toEqual(filters);
  });

  it('accepts a maximum-length search even when JSON escaping expands it', () => {
    const filters = { ...defaults, search: '\u0000'.repeat(512) };
    const storage = memoryStorage();
    saveInventoryPreferences(storage, filters);
    expect(loadInventoryPreferences(storage)).toEqual(filters);
  });

  it.each(['addedFrom', 'addedTo'] as const)(
    'accepts bounded ISO calendar dates and empty or omitted %s',
    (field) => {
      for (const date of [
        '',
        '0001-01-01',
        '0099-12-31',
        '2000-02-29',
        '9999-12-31',
      ]) {
        const filters = { ...defaults, dateAdded: 'custom', [field]: date };
        expect(loadInventoryPreferences(memoryStorage(saved(filters)))).toEqual(
          filters,
        );
      }
    },
  );

  it('accepts an inclusive same-day custom range', () => {
    const filters = { ...custom, addedTo: custom.addedFrom };
    expect(loadInventoryPreferences(memoryStorage(saved(filters)))).toEqual(
      filters,
    );
  });

  it.each(['', '{', 'undefined', 'null', 'true', '1', '"text"', '[]'])(
    'ignores absent, malformed or non-object saved data: %s',
    (raw) => {
      expect(loadInventoryPreferences(memoryStorage(raw))).toBeNull();
    },
  );

  it.each([
    {},
    { filters: defaults },
    { version: 1 },
    { version: 1, filters: null },
    { version: 1, filters: [] },
    { version: 1, filters: 'defaults' },
    { version: 1, filters: 1 },
    { version: 1, filters: true },
    defaults,
  ])('rejects incomplete or malformed envelope %#', (value) => {
    expect(
      loadInventoryPreferences(memoryStorage(JSON.stringify(value))),
    ).toBeNull();
  });

  it.each([undefined, null, '1', true, 0, -1, 1.5, 2, [], {}])(
    'requires the exact numeric schema version: %j',
    (version) => {
      expect(
        loadInventoryPreferences(
          memoryStorage(JSON.stringify({ version, filters: defaults })),
        ),
      ).toBeNull();
    },
  );

  it.each(['search', 'format', 'scope', 'sort', 'direction'] as const)(
    'rejects filters missing the required %s field',
    (field) => {
      const filters: Partial<InventoryFilters> = { ...defaults };
      delete filters[field];
      expect(
        loadInventoryPreferences(memoryStorage(saved(filters))),
      ).toBeNull();
    },
  );

  it.each([
    ['search', null],
    ['search', false],
    ['search', 12],
    ['search', []],
    ['search', {}],
    ['search', 'x'.repeat(513)],
    ['format', null],
    ['format', 1],
    ['format', ['AU']],
    ['format', 'MAS'],
    ['format', 'RTAS'],
    ['format', 'TDM'],
    ['format', 'Unknown'],
    ['format', 'au'],
    ['scope', null],
    ['scope', ['User']],
    ['scope', 'Application'],
    ['scope', 'Network'],
    ['scope', 'Custom'],
    ['scope', 'user'],
    ['sort', null],
    ['sort', ['name']],
    ['sort', 'path'],
    ['sort', 'id'],
    ['sort', 'vendor'],
    ['sort', '__proto__'],
    ['direction', null],
    ['direction', ['ascending']],
    ['direction', 'asc'],
    ['direction', 'DESCENDING'],
    ['dateAdded', null],
    ['dateAdded', ['all']],
    ['dateAdded', 7],
    ['dateAdded', '14'],
    ['dateAdded', ''],
    ['addedFrom', null],
    ['addedFrom', ['2024-01-01']],
    ['addedFrom', 20240101],
    ['addedTo', null],
    ['addedTo', {}],
    ['addedTo', false],
  ])('rejects invalid %s value (%#) on both load and save', (field, value) => {
    const filters = { ...defaults, [field as string]: value };
    expect(loadInventoryPreferences(memoryStorage(saved(filters)))).toBeNull();

    const storage = memoryStorage(saved(custom));
    saveInventoryPreferences(storage, filters as InventoryFilters);
    expect(loadInventoryPreferences(storage)).toEqual(custom);
  });

  it.each([
    '0000-01-01',
    '10000-01-01',
    '-001-01-01',
    '2026-00-01',
    '2026-13-01',
    '2026-01-00',
    '2026-01-32',
    '2026-04-31',
    '2026-02-29',
    '1900-02-29',
    '2024-02-30',
    '2026-1-01',
    '2026-01-1',
    '2026-01-01T00:00:00Z',
    ' 2026-01-01',
    '2026-01-01 ',
    '2026-01-01\n',
    'not-a-date',
    'x'.repeat(10000),
  ])('rejects invalid or unbounded calendar endpoints (%#)', (date) => {
    for (const field of ['addedFrom', 'addedTo']) {
      const filters = { ...defaults, dateAdded: 'custom', [field]: date };
      expect(
        loadInventoryPreferences(memoryStorage(saved(filters))),
      ).toBeNull();

      const storage = memoryStorage();
      saveInventoryPreferences(storage, filters as InventoryFilters);
      expect(storage.entries.size).toBe(0);
    }
  });

  it('validates date endpoints even when their date filter is inactive', () => {
    expect(
      loadInventoryPreferences(
        memoryStorage(saved({ ...defaults, addedFrom: '2026-02-30' })),
      ),
    ).toBeNull();
  });

  it('rejects a reversed date range without replacing the last good save', () => {
    const filters = { ...custom, addedFrom: '2027-01-01' };
    expect(loadInventoryPreferences(memoryStorage(saved(filters)))).toBeNull();

    const storage = memoryStorage(saved(defaults));
    saveInventoryPreferences(storage, filters);
    expect(loadInventoryPreferences(storage)).toEqual(defaults);
  });

  it('ignores oversized stored data before attempting to restore it', () => {
    const raw = saved({ ...defaults, ignored: 'x'.repeat(100000) });
    expect(loadInventoryPreferences(memoryStorage(raw))).toBeNull();
  });

  it('returns only whitelisted view fields from otherwise valid cached data', () => {
    const raw = JSON.stringify({
      version: 1,
      filters: {
        ...custom,
        selectedIds: ['plugin-id'],
        inspectedId: 'plugin-id',
        inspectedPlugin: {
          id: 'plugin-id',
          path: '/Library/Private.component',
        },
        inventory: [{ id: 'plugin-id', path: '/Library/Private.component' }],
        path: '/Library/Private.component',
        constructor: { prototype: { polluted: true } },
      },
      selectedIds: ['other-id'],
      inventory: [{ path: '/Users/private/Plugin.vst3' }],
    });

    expect(loadInventoryPreferences(memoryStorage(raw))).toEqual(custom);
  });

  it('does not copy prototype-related properties from parsed JSON', () => {
    const raw = saved(defaults).replace(
      '"search":""',
      '"__proto__":{"polluted":true},"search":""',
    );
    const loaded = loadInventoryPreferences(memoryStorage(raw));
    expect(loaded).toEqual(defaults);
    expect(Object.getPrototypeOf(loaded)).toBe(Object.prototype);
    expect(Object.hasOwn(loaded!, '__proto__')).toBe(false);
  });

  it('saves only view fields, never selections, inspected plugins or inventory', () => {
    const filters = {
      ...custom,
      selectedIds: ['plugin-id'],
      inspectedId: 'plugin-id',
      inspectedPlugin: { id: 'plugin-id', path: '/Library/Private.component' },
      installations: [{ id: 'plugin-id', path: '/Library/Private.component' }],
      paths: ['/Users/private/Plugin.vst3'],
      toJSON() {
        throw new Error('Unrelated serialization must never run');
      },
    };
    const storage = memoryStorage();
    saveInventoryPreferences(storage, filters);

    expect(JSON.parse(storage.getItem(key)!)).toEqual({
      version: 1,
      filters: custom,
    });
    expect(loadInventoryPreferences(storage)).toEqual(custom);
  });

  it.each([null, undefined, [], 'defaults', 1])(
    'ignores malformed runtime save input (%#)',
    (filters) => {
      const storage = memoryStorage();
      expect(() =>
        saveInventoryPreferences(
          storage,
          filters as unknown as InventoryFilters,
        ),
      ).not.toThrow();
      expect(storage.entries.size).toBe(0);
    },
  );

  it('ignores read failures without blocking startup', () => {
    expect(
      loadInventoryPreferences({
        getItem() {
          throw new Error('Storage access denied');
        },
      }),
    ).toBeNull();
  });

  it('ignores write failures without interrupting the renderer', () => {
    expect(() =>
      saveInventoryPreferences(
        {
          setItem() {
            throw new Error('Storage quota exceeded');
          },
        },
        custom,
      ),
    ).not.toThrow();
  });

  it('ignores throwing filter properties without writing a partial save', () => {
    const filters = {
      ...defaults,
      get search(): string {
        throw new Error('Invalid runtime filters');
      },
    };
    const storage = memoryStorage();
    expect(() => saveInventoryPreferences(storage, filters)).not.toThrow();
    expect(storage.entries.size).toBe(0);
  });
});
