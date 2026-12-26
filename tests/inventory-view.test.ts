import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  escapeHtml,
  filterInstallations,
  formatAddedDate,
  formatBytes,
  type InventoryFilters,
} from '../src/renderer/inventory-view';
import type { PluginInstallation } from '../src/shared/plugin';

const filters: InventoryFilters = {
  search: '',
  format: 'all',
  scope: 'all',
  sort: 'name',
  direction: 'ascending',
};
const plugins: PluginInstallation[] = [
  {
    id: 'a',
    name: 'Room 10',
    format: 'AU',
    scope: 'System',
    path: '/Library/Room.component',
    version: '2.0',
    vendor: 'Studio',
    bundleIdentifier: 'test.room',
    architecture: 'Universal',
    apparentSizeBytes: 2048,
    signed: null,
    confidence: 'high',
    state: 'installed',
  },
  {
    id: 'b',
    name: 'Room 2',
    format: 'VST3',
    scope: 'User',
    path: '/Users/test/Room.vst3',
    version: null,
    vendor: null,
    bundleIdentifier: null,
    architecture: 'Unknown',
    apparentSizeBytes: 4096,
    signed: null,
    confidence: 'medium',
    state: 'installed',
  },
];

function datedPlugin(
  id: string,
  addedAt?: string | null,
  overrides: Partial<PluginInstallation> = {},
): PluginInstallation {
  return {
    ...plugins[0],
    id,
    name: id,
    path: `/Library/${id}.component`,
    ...(addedAt === undefined ? {} : { addedAt }),
    ...overrides,
  };
}

function ids(installations: PluginInstallation[]): string[] {
  return installations.map((plugin) => plugin.id);
}

describe('inventory view', () => {
  it('combines format, scope and case-insensitive metadata search', () => {
    expect(
      filterInstallations(plugins, {
        ...filters,
        search: ' STUDIO ',
        format: 'AU',
        scope: 'System',
      }),
    ).toEqual([plugins[0]]);
    expect(
      filterInstallations(plugins, { ...filters, search: '/users/test' }),
    ).toEqual([plugins[1]]);
    expect(
      filterInstallations(plugins, { ...filters, search: 'test.room' }),
    ).toEqual([plugins[0]]);
    expect(
      filterInstallations(plugins, { ...filters, format: 'AU', scope: 'User' }),
    ).toEqual([]);
    expect(
      filterInstallations(plugins, { ...filters, search: 'missing' }),
    ).toEqual([]);
  });

  it('sorts names naturally without mutating the source inventory', () => {
    expect(
      filterInstallations(plugins, filters).map((plugin) => plugin.id),
    ).toEqual(['b', 'a']);
    expect(plugins.map((plugin) => plugin.id)).toEqual(['a', 'b']);
  });

  it('sorts sizes numerically and supports descending order and missing versions', () => {
    expect(
      filterInstallations(plugins, {
        ...filters,
        sort: 'apparentSizeBytes',
        direction: 'descending',
      }).map((plugin) => plugin.id),
    ).toEqual(['b', 'a']);
    expect(
      filterInstallations(plugins, { ...filters, sort: 'version' }).map(
        (plugin) => plugin.id,
      ),
    ).toEqual(['b', 'a']);
    expect(
      filterInstallations(plugins, { ...filters, direction: 'descending' }).map(
        (plugin) => plugin.id,
      ),
    ).toEqual(['a', 'b']);
  });

  it('escapes text and quoted attributes from untrusted bundle metadata', () => {
    expect(escapeHtml('<img src=x onerror="alert(1)"> & \'')).toBe(
      '&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &#39;',
    );
  });

  it('formats apparent sizes without treating unavailable sizes as measured zero', () => {
    expect(formatBytes(0)).toBe('—');
    expect(formatBytes(-1)).toBe('—');
    expect(formatBytes(NaN)).toBe('—');
    expect(formatBytes(1)).toBe('1 KB');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(1024 ** 2)).toBe('1.0 MB');
    expect(formatBytes(1024 ** 3)).toBe('1.0 GB');
  });
});

describe('date-added filtering and sorting', () => {
  const now = new Date(2026, 11, 23, 12, 30, 45, 123);
  const unknownDates = [
    datedPlugin('missing'),
    datedPlugin('null', null),
    datedPlugin('empty', ''),
    datedPlugin('invalid', 'not-a-date'),
    datedPlugin('invalid-month', '2026-13-01T00:00:00Z'),
  ];

  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps older filter fixtures compatible and includes all dates by default', () => {
    const inventory = [
      ...plugins,
      ...unknownDates,
      datedPlugin('future', new Date(now.getTime() + 1).toISOString()),
      datedPlugin('old', '2000-01-01T00:00:00Z'),
    ];
    const expected = filterInstallations(inventory, filters, now);
    expect(expected).toHaveLength(inventory.length);
    expect(
      filterInstallations(inventory, { ...filters, dateAdded: 'all' }, now),
    ).toEqual(expected);
  });

  it('selects only missing, null, empty and invalid dates for unknown', () => {
    expect(
      ids(
        filterInstallations(
          [datedPlugin('known', now.toISOString()), ...unknownDates],
          { ...filters, dateAdded: 'unknown' },
          now,
        ),
      ),
    ).toEqual(['empty', 'invalid', 'invalid-month', 'missing', 'null']);
  });

  it.each(['7', '30', '90', '365'] as const)(
    'includes today and the previous N - 1 local days for %s',
    (dateAdded) => {
      const start = new Date(now);
      start.setHours(0, 0, 0, 0);
      start.setDate(start.getDate() - (Number(dateAdded) - 1));
      const inventory = [
        datedPlugin('before', new Date(start.getTime() - 1).toISOString()),
        datedPlugin('start', start.toISOString()),
        datedPlugin('now', now.toISOString()),
        datedPlugin('future', new Date(now.getTime() + 1).toISOString()),
        datedPlugin('tomorrow', new Date(2026, 11, 24).toISOString()),
        ...unknownDates,
      ];
      const originalNow = now.getTime();
      expect(
        ids(filterInstallations(inventory, { ...filters, dateAdded }, now)),
      ).toEqual(['now', 'start']);
      expect(now.getTime()).toBe(originalNow);
      expect(ids(inventory).slice(0, 5)).toEqual([
        'before',
        'start',
        'now',
        'future',
        'tomorrow',
      ]);
    },
  );

  it('uses the current time when now is omitted', () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    expect(
      ids(
        filterInstallations(
          [
            datedPlugin('current', now.toISOString()),
            datedPlugin('future', new Date(now.getTime() + 1).toISOString()),
          ],
          { ...filters, dateAdded: '7' },
        ),
      ),
    ).toEqual(['current']);
  });

  it('combines date filters with metadata search, format, scope and sorting', () => {
    const inventory = [
      datedPlugin('z-match', now.toISOString()),
      datedPlugin('a-match', now.toISOString()),
      datedPlugin('wrong-format', now.toISOString(), { format: 'VST3' }),
      datedPlugin('wrong-scope', now.toISOString(), { scope: 'User' }),
      datedPlugin('wrong-search', now.toISOString(), { vendor: 'Other' }),
      datedPlugin('too-old', '2000-01-01T00:00:00Z'),
      datedPlugin('unknown'),
    ];
    expect(
      ids(
        filterInstallations(
          inventory,
          {
            ...filters,
            search: ' STUDIO ',
            format: 'AU',
            scope: 'System',
            dateAdded: '7',
            direction: 'descending',
          },
          now,
        ),
      ),
    ).toEqual(['z-match', 'a-match']);
  });

  it('restores all dates when resetting the date filter, ignoring stale endpoints', () => {
    const inventory = [
      datedPlugin('known', now.toISOString()),
      ...unknownDates,
    ];
    const custom: InventoryFilters = {
      ...filters,
      dateAdded: 'custom',
      addedFrom: '2020-01-01',
      addedTo: '2020-01-02',
    };
    expect(filterInstallations(inventory, custom, now)).toEqual([]);
    expect(
      filterInstallations(
        inventory,
        { ...custom, dateAdded: 'all', addedFrom: '', addedTo: '' },
        now,
      ),
    ).toEqual(filterInstallations(inventory, filters, now));
    expect(
      filterInstallations(
        inventory,
        { ...filters, dateAdded: 'all', addedFrom: 'invalid', addedTo: 'bad' },
        now,
      ),
    ).toEqual(filterInstallations(inventory, filters, now));
  });

  it('treats a completely empty custom range as all, including unknown dates', () => {
    const inventory = [
      datedPlugin('known', now.toISOString()),
      ...unknownDates,
    ];
    for (const endpoints of [{}, { addedFrom: '', addedTo: '' }]) {
      expect(
        filterInstallations(
          inventory,
          { ...filters, dateAdded: 'custom', ...endpoints },
          now,
        ),
      ).toEqual(filterInstallations(inventory, filters, now));
    }
  });

  it('supports either open endpoint and excludes unknowns when any limit is set', () => {
    const inventory = [
      datedPlugin(
        'before',
        new Date(2026, 11, 22, 23, 59, 59, 999).toISOString(),
      ),
      datedPlugin('start', new Date(2026, 11, 23).toISOString()),
      datedPlugin('end', new Date(2026, 11, 23, 23, 59, 59, 999).toISOString()),
      datedPlugin('after', new Date(2026, 11, 24).toISOString()),
      ...unknownDates,
    ];
    expect(
      ids(
        filterInstallations(
          inventory,
          {
            ...filters,
            dateAdded: 'custom',
            addedFrom: '2026-12-23',
            addedTo: '',
          },
          now,
        ),
      ),
    ).toEqual(['after', 'end', 'start']);
    expect(
      ids(
        filterInstallations(
          inventory,
          {
            ...filters,
            dateAdded: 'custom',
            addedFrom: '',
            addedTo: '2026-12-23',
          },
          now,
        ),
      ),
    ).toEqual(['before', 'end', 'start']);
  });

  it('includes complete custom days, even after now, but excludes the next midnight', () => {
    const inventory = [
      datedPlugin(
        'before',
        new Date(2026, 11, 22, 23, 59, 59, 999).toISOString(),
      ),
      datedPlugin('start', new Date(2026, 11, 23).toISOString()),
      datedPlugin('end', new Date(2026, 11, 24, 23, 59, 59, 999).toISOString()),
      datedPlugin('after', new Date(2026, 11, 25).toISOString()),
      ...unknownDates,
    ];
    expect(
      ids(
        filterInstallations(
          inventory,
          {
            ...filters,
            dateAdded: 'custom',
            addedFrom: '2026-12-23',
            addedTo: '2026-12-24',
          },
          now,
        ),
      ),
    ).toEqual(['end', 'start']);
  });

  it.each([
    ['2026-12-24', '2026-12-23'],
    ['2026-02-29', ''],
    ['', '2026-02-30'],
    ['2026-04-31', ''],
    ['2026-13-01', ''],
    ['', '2026-00-01'],
    ['2026-01-00', ''],
    ['2026-2-01', ''],
    ['', '2026-01-1'],
    ['2026-12-23T00:00:00Z', ''],
    ['', '2026-12-23 '],
    ['invalid', ''],
  ])(
    'returns no matches for invalid or reversed custom range %s / %s',
    (addedFrom, addedTo) => {
      expect(
        filterInstallations(
          [datedPlugin('known', now.toISOString()), ...unknownDates],
          { ...filters, dateAdded: 'custom', addedFrom, addedTo },
          now,
        ),
      ).toEqual([]);
    },
  );

  it('accepts leap days and does not remap years below 100 to the 1900s', () => {
    const earlyYear = new Date(0);
    earlyYear.setFullYear(99, 11, 23);
    earlyYear.setHours(12, 0, 0, 0);
    for (const [day, timestamp] of [
      ['2024-02-29', new Date(2024, 1, 29, 12).toISOString()],
      ['0099-12-23', earlyYear.toISOString()],
    ]) {
      expect(
        ids(
          filterInstallations(
            [datedPlugin('match', timestamp)],
            { ...filters, dateAdded: 'custom', addedFrom: day, addedTo: day },
            now,
          ),
        ),
      ).toEqual(['match']);
    }
  });

  it.each(['ascending', 'descending'] as const)(
    'sorts by timestamps with offsets, keeping unknowns last in %s order',
    (direction) => {
      const inventory = [
        ...unknownDates,
        datedPlugin('older', '2026-12-23T23:00:00+14:00'),
        datedPlugin('epoch', '1970-01-01T00:00:00Z'),
        datedPlugin('newer', '2026-12-23T01:00:00-10:00'),
        datedPlugin('before-epoch', '1969-12-31T23:59:59Z'),
      ];
      const original = [...inventory];
      expect(
        ids(
          filterInstallations(inventory, {
            ...filters,
            sort: 'addedAt',
            direction,
          }),
        ),
      ).toEqual([
        ...(direction === 'ascending'
          ? ['before-epoch', 'epoch', 'older', 'newer']
          : ['newer', 'older', 'epoch', 'before-epoch']),
        'empty',
        'invalid',
        'invalid-month',
        'missing',
        'null',
      ]);
      expect(inventory).toEqual(original);
    },
  );

  it.each(['ascending', 'descending'] as const)(
    'breaks equal timestamp and unknown ties consistently by name then path in %s order',
    (direction) => {
      const inventory = [
        datedPlugin('unknown-b', null, { name: 'Unknown', path: '/b' }),
        datedPlugin('known-z', '2026-12-23T10:00:00Z', { name: 'Zed' }),
        datedPlugin('known-b', '2026-12-23T11:00:00+01:00', {
          name: 'Same',
          path: '/b',
        }),
        datedPlugin('unknown-a', undefined, { name: 'Unknown', path: '/a' }),
        datedPlugin('known-a', '2026-12-23T05:00:00-05:00', {
          name: 'Same',
          path: '/a',
        }),
      ];
      expect(
        ids(
          filterInstallations(inventory, {
            ...filters,
            sort: 'addedAt',
            direction,
          }),
        ),
      ).toEqual(['known-a', 'known-b', 'known-z', 'unknown-a', 'unknown-b']);
    },
  );
});

describe.each([
  ['UTC', 0],
  ['America/New_York', 300],
  ['Europe/Paris', -60],
  ['Asia/Tokyo', -540],
  ['America/Sao_Paulo', 180],
] as const)(
  'date-added local calendar behavior in %s',
  (timeZone, winterOffset) => {
    beforeEach(() => {
      vi.stubEnv('TZ', timeZone);
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('uses local custom-day boundaries rather than UTC date strings', () => {
      expect(new Date(2026, 0, 1).getTimezoneOffset()).toBe(winterOffset);
      const start = new Date(2026, 11, 23);
      const end = new Date(2026, 11, 24);
      const inventory = [
        datedPlugin('before', new Date(start.getTime() - 1).toISOString()),
        datedPlugin('start', start.toISOString()),
        datedPlugin('end', new Date(end.getTime() - 1).toISOString()),
        datedPlugin('after', end.toISOString()),
      ];
      expect(
        ids(
          filterInstallations(inventory, {
            ...filters,
            dateAdded: 'custom',
            addedFrom: '2026-12-23',
            addedTo: '2026-12-23',
          }),
        ),
      ).toEqual(['end', 'start']);
    });

    it.each([
      [2026, 2, 8],
      [2026, 10, 1],
      [2026, 2, 29],
      [2026, 9, 25],
      [2018, 10, 4],
    ])(
      'keeps the complete DST transition day %i-%i-%i in custom ranges',
      (year, month, day) => {
        const start = new Date(year, month, day);
        const next = new Date(year, month, day + 1);
        const addedDay = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const inventory = [
          datedPlugin('before', new Date(start.getTime() - 1).toISOString()),
          datedPlugin('first', start.toISOString()),
          datedPlugin('last', new Date(next.getTime() - 1).toISOString()),
          datedPlugin('next', next.toISOString()),
        ];
        expect(
          ids(
            filterInstallations(inventory, {
              ...filters,
              dateAdded: 'custom',
              addedFrom: addedDay,
              addedTo: addedDay,
            }),
          ),
        ).toEqual(['first', 'last']);
      },
    );

    it.each([
      [2026, 2, 11, 2026, 2, 5],
      [2026, 10, 4, 2026, 9, 29],
      [2026, 3, 1, 2026, 2, 26],
      [2026, 9, 28, 2026, 9, 22],
      [2018, 10, 4, 2018, 9, 29],
    ])(
      'counts seven calendar days across DST at %i-%i-%i',
      (year, month, day, startYear, startMonth, startDay) => {
        const now = new Date(year, month, day, 12);
        const start = new Date(startYear, startMonth, startDay);
        expect(
          ids(
            filterInstallations(
              [
                datedPlugin(
                  'before',
                  new Date(start.getTime() - 1).toISOString(),
                ),
                datedPlugin('start', start.toISOString()),
                datedPlugin('now', now.toISOString()),
                datedPlugin(
                  'future',
                  new Date(now.getTime() + 1).toISOString(),
                ),
              ],
              { ...filters, dateAdded: '7' },
              now,
            ),
          ),
        ).toEqual(['now', 'start']);
      },
    );

    it('interprets timestamp offsets when filtering and formatting a local day', () => {
      const expectedDate = new Date('2026-12-23T10:30:00Z');
      const equivalentOffset = '2026-12-24T00:30:00+14:00';
      expect(
        ids(
          filterInstallations(
            [
              datedPlugin('offset', equivalentOffset),
              datedPlugin('outside', '2026-12-23T23:30:00-10:00'),
            ],
            {
              ...filters,
              dateAdded: 'custom',
              addedFrom: '2026-12-23',
              addedTo: '2026-12-23',
            },
          ),
        ),
      ).toEqual(['offset']);
      expect(formatAddedDate(equivalentOffset)).toBe(
        new Intl.DateTimeFormat(undefined, {
          year: 'numeric',
          month: 'numeric',
          day: 'numeric',
        }).format(expectedDate),
      );
    });
  },
);

describe('formatAddedDate', () => {
  it.each([undefined, null, '', 'not-a-date', '2026-13-01T00:00:00Z'])(
    'shows Not available for %s',
    (value) => {
      expect(formatAddedDate(value)).toBe('Not available');
    },
  );

  it('uses the user locale with numeric year, month and day', () => {
    const timestamp = '2026-12-23T23:30:00-10:00';
    expect(formatAddedDate(timestamp)).toBe(
      new Intl.DateTimeFormat(undefined, {
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
      }).format(new Date(timestamp)),
    );
    expect(formatAddedDate('1970-01-01T00:00:00Z')).not.toBe('Not available');
  });
});
