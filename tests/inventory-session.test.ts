import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { InventorySession } from '../src/main/inventory/inventory-session';
import type { ScanRoot } from '../src/main/inventory/scanner';
import type {
  InventorySummary,
  PluginInstallation,
} from '../src/shared/plugin';

const filename = 'inventory-session.json';
const png =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const timestamp = '2026-12-30T12:34:56.000Z';
type CachedInventory = InventorySummary & {
  scannedAt?: string;
  fromCache?: boolean;
  cacheWarning?: string;
};

describe('display-only inventory session (real temporary files)', () => {
  let temporary: string;
  let directory: string;
  let cachePath: string;
  let roots: ScanRoot[];
  let session: InventorySession;

  beforeEach(async () => {
    temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'inventory-session-'));
    directory = path.join(temporary, 'legacy-profile');
    await fs.mkdir(directory, { mode: 0o700 });
    cachePath = path.join(directory, filename);
    roots = [
      {
        path: path.join(temporary, 'Components'),
        format: 'AU',
        scope: 'User',
        extensions: ['.component'],
      },
      {
        path: path.join(temporary, 'VST3'),
        format: 'VST3',
        scope: 'System',
        extensions: ['.vst3'],
      },
    ];
    session = new InventorySession(directory, roots);
  });

  afterEach(async () => {
    await fs.rm(temporary, { recursive: true, force: true });
  });

  function plugin(name = 'Fixture', root = roots[0]): PluginInstallation {
    const pluginPath = path.join(root.path, `${name}${root.extensions[0]}`);
    return {
      id: `${root.format}:${pluginPath}`,
      name,
      format: root.format,
      scope: root.scope,
      path: pluginPath,
      version: '1.2.3',
      vendor: 'Fixture Vendor',
      bundleIdentifier: 'test.fixture',
      architecture: 'Universal',
      apparentSizeBytes: 12345,
      signed: null,
      confidence: 'high',
      state: 'installed',
      addedAt: '2024-02-29T10:20:30.000Z',
      iconDataUrl: png,
    };
  }

  function inventory(
    installations: PluginInstallation[] = [plugin()],
  ): InventorySummary {
    return {
      scannedRoots: roots.map((root) => root.path),
      installations,
      warnings: ['A fixture scan warning'],
    };
  }

  function record(value: unknown = inventory(), version: unknown = 1) {
    return { version, scannedAt: timestamp, inventory: value };
  }

  async function writeRecord(value: unknown): Promise<void> {
    await fs.writeFile(cachePath, JSON.stringify(value), { mode: 0o600 });
  }

  async function diskInventory(): Promise<CachedInventory | null> {
    return new InventorySession(directory, roots).load();
  }

  it('returns null for a missing cache without creating a profile or inventory', async () => {
    expect(await session.load()).toBeNull();
    const missing = new InventorySession(
      path.join(temporary, 'missing'),
      roots,
    );
    expect(await missing.load()).toBeNull();
    await missing.remove([plugin().id]);
    await missing.restore(plugin());
    await expect(
      fs.lstat(path.join(temporary, 'missing')),
    ).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect(await fs.readdir(directory)).toEqual([]);
  });

  it('persists and restores metadata, icons and dates across instances without scanning roots', async () => {
    const input = inventory();
    const before = Date.now();
    const saved: CachedInventory = await session.recordScan(input);
    expect(saved).toMatchObject({ ...input, fromCache: false });
    expect(saved.cacheWarning).toBeUndefined();
    expect(Date.parse(saved.scannedAt!)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(saved.scannedAt!)).toBeLessThanOrEqual(Date.now());
    expect(input).not.toHaveProperty('scannedAt');
    expect(await diskInventory()).toEqual({ ...saved, fromCache: true });
    expect(JSON.parse(await fs.readFile(cachePath, 'utf8'))).toEqual({
      version: 1,
      scannedAt: saved.scannedAt,
      inventory: input,
    });
    expect((await fs.stat(cachePath)).mode & 0o777).toBe(0o600);
    expect(await fs.readdir(directory)).toEqual([filename]);
    await expect(fs.lstat(roots[0].path)).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('round-trips an empty inventory rather than treating it as absent', async () => {
    const input = { scannedRoots: [], installations: [], warnings: [] };
    const saved = await session.recordScan(input);
    expect(saved).not.toHaveProperty('cacheWarning');
    expect(await diskInventory()).toMatchObject({ ...input, fromCache: true });
  });

  it('strips unknown fields and never trusts persisted freshness or warning claims', async () => {
    const input = {
      ...inventory(),
      fromCache: false,
      cacheWarning: 'forged',
      authorization: 'allowed',
      installations: [
        { ...plugin(), arbitraryRendererPayload: { secret: true } },
      ],
    };
    await writeRecord({ ...record(input), arbitrary: 'ignored' });
    expect(await session.load()).toEqual({
      ...inventory(),
      scannedAt: timestamp,
      fromCache: true,
    });
    const saved = await session.recordScan(input);
    expect(saved).not.toHaveProperty('authorization');
    expect(saved).not.toHaveProperty('cacheWarning');
    expect(saved.installations[0]).not.toHaveProperty(
      'arbitraryRendererPayload',
    );
    expect(await fs.readFile(cachePath, 'utf8')).not.toContain('forged');
  });

  it('keeps the latest in-memory snapshot isolated from caller changes and disk edits', async () => {
    const input = inventory();
    const saved = await session.recordScan(input);
    input.installations[0].name = 'caller changed input';
    saved.installations[0].name = 'caller changed output';
    await fs.writeFile(cachePath, 'corrupt after successful save');
    const loaded = (await session.load())!;
    expect(loaded.installations[0].name).toBe('Fixture');
    loaded.installations[0].name = 'caller changed load';
    expect((await session.load())!.installations[0].name).toBe('Fixture');
    expect(await diskInventory()).toBeNull();
  });

  it.each(['', '{"version":1,', 'null', '[]', 'not json'])(
    'ignores missing/truncated/non-object JSON %j without startup errors',
    async (contents) => {
      await fs.writeFile(cachePath, contents);
      expect(await session.load()).toBeNull();
      expect(await fs.readFile(cachePath, 'utf8')).toBe(contents);
    },
  );

  it.each([0, 2, '1', null, false])(
    'ignores invalid schema version %j',
    async (version) => {
      await writeRecord(record(inventory(), version));
      expect(await session.load()).toBeNull();
    },
  );

  it.each(['invalid', '2026-02-30T00:00:00.000Z', '2026-12-31', 123, null])(
    'rejects invalid scan timestamp %j',
    async (scannedAt) => {
      await writeRecord({ ...record(), scannedAt });
      expect(await session.load()).toBeNull();
    },
  );

  const invalidFields: [string, unknown][] = [
    ['id', 'forged-id'],
    ['id', 'x'.repeat(4097)],
    ['name', 7],
    ['name', 'x'.repeat(4097)],
    ['format', 'AudioUnit'],
    ['scope', 'Administrator'],
    ['version', {}],
    ['vendor', 42],
    ['bundleIdentifier', []],
    ['architecture', 'arm64'],
    ['apparentSizeBytes', -1],
    ['apparentSizeBytes', '123'],
    ['apparentSizeBytes', null],
    ['signed', 'yes'],
    ['confidence', 'trusted'],
    ['state', 'removed'],
    ['addedAt', '2024-02-30T00:00:00.000Z'],
    ['addedAt', 'yesterday'],
    ['addedAt', 123],
    ['iconDataUrl', 'https://example.test/icon.png'],
    ['iconDataUrl', 'data:image/svg+xml;base64,PHN2Zy8+'],
    ['iconDataUrl', 'data:image/png;base64,AAAA'],
    ['iconDataUrl', `${png}=`],
    ['iconDataUrl', `data:image/png;base64,${'A'.repeat(64 * 1024)}`],
  ];

  it.each(invalidFields)(
    'rejects invalid installation field %s = %j',
    async (field, value) => {
      await writeRecord(record(inventory([{ ...plugin(), [field]: value }])));
      expect(await session.load()).toBeNull();
    },
  );

  it.each([
    'relative.component',
    '/elsewhere/Fixture.component',
    'nested',
    'traversal',
    'extension',
    'scope',
    'format',
    'nul',
  ])(
    'rejects installation paths outside the exact allowed root contract: %s',
    async (kind) => {
      const item = plugin();
      if (kind === 'nested')
        item.path = path.join(roots[0].path, 'nested', 'Fixture.component');
      else if (kind === 'traversal')
        item.path = `${roots[0].path}/../Components/Fixture.component`;
      else if (kind === 'extension')
        item.path = path.join(roots[0].path, 'Fixture.vst3');
      else if (kind === 'scope') item.scope = 'System';
      else if (kind === 'format') item.format = 'VST3';
      else if (kind === 'nul') item.path += '\0';
      else item.path = kind;
      item.id = `${item.format}:${item.path}`;
      await writeRecord(record(inventory([item])));
      expect(await session.load()).toBeNull();
    },
  );

  it.each([
    'missing field',
    'duplicate IDs',
    'foreign root',
    'duplicate roots',
    'too many installations',
    'too many warnings',
    'long warning',
    'non-array warnings',
    'non-array installations',
    'non-array roots',
  ])('rejects invalid summary schema: %s', async (kind) => {
    const value: Record<string, unknown> = { ...inventory() };
    if (kind === 'missing field') delete value.warnings;
    if (kind === 'duplicate IDs') value.installations = [plugin(), plugin()];
    if (kind === 'foreign root') value.scannedRoots = ['/arbitrary'];
    if (kind === 'duplicate roots')
      value.scannedRoots = [roots[0].path, roots[0].path];
    if (kind === 'too many installations')
      value.installations = Array.from({ length: 10001 }, (_, i) =>
        plugin(`P${i}`),
      );
    if (kind === 'too many warnings')
      value.warnings = Array(1001).fill('warning');
    if (kind === 'long warning') value.warnings = ['w'.repeat(4097)];
    if (kind === 'non-array warnings') value.warnings = 'warning';
    if (kind === 'non-array installations') value.installations = {};
    if (kind === 'non-array roots') value.scannedRoots = null;
    await writeRecord(record(value));
    expect(await session.load()).toBeNull();
  });

  it('bounds cache reads before allocating an oversized sparse file', async () => {
    const file = await fs.open(cachePath, 'wx', 0o600);
    await file.truncate(64 * 1024 * 1024 + 1);
    await file.close();
    expect(await session.load()).toBeNull();
    expect((await fs.stat(cachePath)).size).toBe(64 * 1024 * 1024 + 1);
  });

  it('accepts the exact installation, warning and string bounds', async () => {
    const input = inventory(
      Array.from({ length: 10000 }, (_, i) => ({
        ...plugin(`P${i}`),
        iconDataUrl: null,
      })),
    );
    input.warnings = Array(1000).fill('w'.repeat(4096));
    input.installations[0].name = 'n'.repeat(4096);
    const saved = await session.recordScan(input);
    expect(saved).not.toHaveProperty('cacheWarning');
    const loaded = await diskInventory();
    expect(loaded!.installations).toHaveLength(10000);
    expect(loaded!.warnings).toHaveLength(1000);
    expect(loaded!.installations[0].name).toHaveLength(4096);
  });

  it('accepts optional null/absent metadata and every declared enum value', async () => {
    const formats = [
      'AU',
      'VST2',
      'VST3',
      'MAS',
      'AAX',
      'CLAP',
      'RTAS',
      'TDM',
      'Unknown',
    ] as const;
    roots = formats.map((format, i) => ({
      path: path.join(temporary, format),
      format,
      scope: (['User', 'System', 'Application', 'Network', 'Custom'] as const)[
        i % 5
      ],
      extensions: ['.fixture'],
    }));
    session = new InventorySession(directory, roots);
    const input = inventory(
      roots.map((root, i) => {
        const item = plugin(`P${i}`, root);
        item.architecture = (
          ['Apple Silicon', 'Intel', 'Universal', 'Legacy', 'Unknown'] as const
        )[i % 5];
        item.confidence = (['high', 'medium', 'low'] as const)[i % 3];
        item.state = i % 2 ? 'installed' : 'disabled';
        item.signed = i % 2 === 0;
        item.version = item.vendor = item.bundleIdentifier = null;
        delete item.iconDataUrl;
        delete item.addedAt;
        item.apparentSizeBytes = 0;
        return item;
      }),
    );
    expect(await session.recordScan(input)).not.toHaveProperty('cacheWarning');
    expect(await diskInventory()).toMatchObject(input);
  });

  it('never reads or overwrites a leaf symlink target, including invalidation', async () => {
    const canary = path.join(temporary, 'outside-canary');
    const contents = JSON.stringify(record());
    await fs.writeFile(canary, contents);
    await fs.symlink(canary, cachePath);
    expect(await session.load()).toBeNull();
    const saved = await session.recordScan(inventory());
    expect(saved).toHaveProperty('cacheWarning', expect.any(String));
    expect((await fs.lstat(cachePath)).isSymbolicLink()).toBe(true);
    expect(await fs.readFile(canary, 'utf8')).toBe(contents);
    await session.invalidate();
    await expect(fs.lstat(cachePath)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readFile(canary, 'utf8')).toBe(contents);
    expect(await session.load()).toBeNull();
  });

  it('refuses a symlinked profile and preserves its outside cache', async () => {
    const outside = path.join(temporary, 'outside');
    await fs.mkdir(outside, { mode: 0o700 });
    const outsideCache = path.join(outside, filename);
    await fs.writeFile(outsideCache, JSON.stringify(record()));
    await fs.rmdir(directory);
    await fs.symlink(outside, directory);
    expect(await session.load()).toBeNull();
    expect(await session.recordScan(inventory())).toHaveProperty(
      'cacheWarning',
    );
    await session.invalidate();
    expect(JSON.parse(await fs.readFile(outsideCache, 'utf8'))).toEqual(
      record(),
    );
  });

  it('rejects an ancestor redirected after the profile identity was established', async () => {
    await session.recordScan(inventory());
    const original = path.join(temporary, 'original-profile');
    await fs.rename(directory, original);
    const outside = path.join(temporary, 'outside');
    await fs.mkdir(outside, { mode: 0o700 });
    await fs.writeFile(path.join(outside, filename), 'outside canary');
    await fs.symlink(outside, directory);
    expect(await session.recordScan(inventory([]))).toHaveProperty(
      'cacheWarning',
    );
    await session.invalidate();
    expect(await fs.readFile(path.join(outside, filename), 'utf8')).toBe(
      'outside canary',
    );
  });

  it('ignores hard-linked files without altering their other link', async () => {
    const canary = path.join(temporary, 'hard-link-canary');
    await fs.writeFile(canary, JSON.stringify(record()));
    await fs.link(canary, cachePath);
    expect(await session.load()).toBeNull();
    expect(await session.recordScan(inventory([]))).toHaveProperty(
      'cacheWarning',
    );
    await session.invalidate();
    expect(JSON.parse(await fs.readFile(canary, 'utf8'))).toEqual(record());
  });

  it('persists removal of only successful IDs, preserving the original scan time', async () => {
    await writeRecord(
      record(inventory([plugin('A'), plugin('B'), plugin('C')])),
    );
    await session.remove([
      plugin('A').id,
      plugin('C').id,
      plugin('A').id,
      'unknown',
    ]);
    const loaded = await diskInventory();
    expect(loaded).toMatchObject({
      scannedAt: timestamp,
      fromCache: true,
      installations: [plugin('B')],
    });
    expect(loaded!.warnings).toEqual(['A fixture scan warning']);
    await session.remove([plugin('B').id]);
    expect((await diskInventory())!.installations).toEqual([]);
  });

  it('upserts restored installations without duplicates or changing scan time', async () => {
    await writeRecord(record(inventory([plugin('A'), plugin('B')])));
    const updated = { ...plugin('A'), version: '2.0', arbitrary: 'strip me' };
    await session.restore(updated);
    await session.restore(plugin('C', roots[1]));
    await session.restore(plugin('C', roots[1]));
    const loaded = await diskInventory();
    expect(loaded!.scannedAt).toBe(timestamp);
    expect(loaded!.installations).toEqual([
      { ...plugin('A'), version: '2.0' },
      plugin('B'),
      plugin('C', roots[1]),
    ]);
    expect(await session.load()).toEqual(loaded);
  });

  it('does not construct a fake inventory on remove/restore before the first scan', async () => {
    await session.remove([plugin().id]);
    await session.restore(plugin());
    expect(await session.load()).toBeNull();
    expect(await fs.readdir(directory)).toEqual([]);
  });

  it('validates before writing and keeps the previous snapshot for malformed scans/restores', async () => {
    await session.recordScan(inventory());
    const previous = await fs.readFile(cachePath, 'utf8');
    const bad = { ...plugin(), apparentSizeBytes: Number.POSITIVE_INFINITY };
    expect(await session.recordScan(inventory([bad]))).toHaveProperty(
      'cacheWarning',
    );
    await session.restore({ ...plugin(), path: '/outside/Fixture.component' });
    expect(await fs.readFile(cachePath, 'utf8')).toBe(previous);
    expect((await session.load())!.installations).toEqual([plugin()]);
    expect(
      await session.recordScan(
        inventory([{ ...plugin(), apparentSizeBytes: Number.NaN }]),
      ),
    ).toHaveProperty('cacheWarning');
    expect(await fs.readFile(cachePath, 'utf8')).toBe(previous);
  });

  it('rejects serialization beyond 64 MiB before writing or replacing valid memory', async () => {
    await session.recordScan(inventory());
    const previous = await fs.readFile(cachePath, 'utf8');
    const large = 'm'.repeat(4096);
    const tooLarge = inventory(
      Array.from({ length: 4200 }, (_, i) => ({
        ...plugin(`P${i}`),
        name: large,
        version: large,
        vendor: large,
        bundleIdentifier: large,
        iconDataUrl: null,
      })),
    );
    const result = await session.recordScan(tooLarge);
    expect(result).toHaveProperty(
      'cacheWarning',
      expect.stringMatching(/64 MiB/),
    );
    expect(await fs.readFile(cachePath, 'utf8')).toBe(previous);
    expect((await session.load())!.installations).toEqual([plugin()]);
    expect(await fs.readdir(directory)).toEqual([filename]);
  });

  it('rejects restore overflow without discarding the previous full snapshot', async () => {
    const input = inventory(
      Array.from({ length: 10000 }, (_, i) => ({
        ...plugin(`P${i}`),
        iconDataUrl: null,
      })),
    );
    await session.recordScan(input);
    const previous = await fs.readFile(cachePath, 'utf8');
    await session.restore(plugin('OneTooMany'));
    expect(await fs.readFile(cachePath, 'utf8')).toBe(previous);
    expect((await session.load())!.installations).toHaveLength(10000);
    await session.restore({ ...plugin('P0'), version: 'updated' });
    expect((await diskInventory())!.installations[0].version).toBe('updated');
  });

  it('refuses a non-private profile without changing its existing cache', async () => {
    await writeRecord(record());
    const previous = await fs.readFile(cachePath, 'utf8');
    await fs.chmod(directory, 0o755);
    expect(await session.load()).toBeNull();
    expect(await session.recordScan(inventory([]))).toHaveProperty(
      'cacheWarning',
    );
    await session.invalidate();
    expect(await fs.readFile(cachePath, 'utf8')).toBe(previous);
  });

  it('uses the pinned profile identity when an ancestor is redirected', async () => {
    const ancestor = path.join(temporary, 'ancestor');
    const profile = path.join(ancestor, 'profile');
    await fs.mkdir(profile, { recursive: true, mode: 0o700 });
    const nested = new InventorySession(profile, roots);
    await nested.recordScan(inventory());
    await fs.rename(ancestor, `${ancestor}-original`);
    const outside = path.join(temporary, 'outside-ancestor');
    await fs.mkdir(path.join(outside, 'profile'), {
      recursive: true,
      mode: 0o700,
    });
    const canary = path.join(outside, 'profile', filename);
    await fs.writeFile(canary, 'outside canary');
    await fs.symlink(outside, ancestor);
    expect(await nested.recordScan(inventory([]))).toHaveProperty(
      'cacheWarning',
    );
    await nested.invalidate();
    expect(await fs.readFile(canary, 'utf8')).toBe('outside canary');
  });

  it('copies trusted root configuration rather than retaining mutable caller arrays', async () => {
    const original = inventory();
    roots[0].path = '/outside';
    roots[0].extensions.length = 0;
    expect(await session.recordScan(original)).not.toHaveProperty(
      'cacheWarning',
    );
    expect((await session.load())!.installations).toEqual(
      original.installations,
    );
  });

  it('returns the successful scan and keeps its latest memory when saving fails', async () => {
    await fs.mkdir(cachePath);
    await fs.writeFile(path.join(cachePath, 'canary'), 'keep');
    const saved = await session.recordScan(inventory());
    expect(saved).toMatchObject({
      installations: [plugin()],
      fromCache: false,
      scannedAt: expect.any(String),
      cacheWarning: expect.stringMatching(/cache|sav|persist/i),
    });
    expect((await session.load())!.installations).toEqual([plugin()]);
    expect(await fs.readFile(path.join(cachePath, 'canary'), 'utf8')).toBe(
      'keep',
    );
    await session.invalidate();
    expect(await session.load()).toBeNull();
    expect(await fs.readFile(path.join(cachePath, 'canary'), 'utf8')).toBe(
      'keep',
    );
  });

  it.each(['remove', 'restore'] as const)(
    'best-effort invalidates a blocked persistence leaf after %s without following its target',
    async (operation) => {
      await session.recordScan(inventory([plugin('A'), plugin('B')]));
      const canary = path.join(temporary, 'mutation-canary');
      await fs.writeFile(canary, 'unchanged outside');
      await fs.unlink(cachePath);
      await fs.symlink(canary, cachePath);
      if (operation === 'remove') await session.remove([plugin('A').id]);
      else await session.restore(plugin('C'));
      expect(await fs.readFile(canary, 'utf8')).toBe('unchanged outside');
      await expect(fs.lstat(cachePath)).rejects.toMatchObject({
        code: 'ENOENT',
      });
      expect(await diskInventory()).toBeNull();
      expect(
        (await session.load())!.installations.map((item) => item.name),
      ).toEqual(operation === 'remove' ? ['B'] : ['A', 'B', 'C']);
    },
  );

  it('invalidates the memory and regular on-disk snapshot, idempotently', async () => {
    await session.recordScan(inventory());
    await session.invalidate();
    await session.invalidate();
    expect(await session.load()).toBeNull();
    expect(await diskInventory()).toBeNull();
    expect(await fs.readdir(directory)).toEqual([]);
  });
});
