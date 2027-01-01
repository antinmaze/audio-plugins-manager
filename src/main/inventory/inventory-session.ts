import { randomUUID } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import type { ScanRoot } from './scanner';
import type {
  Architecture,
  InventorySummary,
  PluginFormat,
  PluginInstallation,
  PluginScope,
} from '../../shared/plugin';

const FILENAME = 'inventory-session.json';
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_INSTALLATIONS = 10000;
const MAX_WARNINGS = 1000;
const MAX_STRING = 4096;
const MAX_ICON = 64 * 1024;
const formats: readonly PluginFormat[] = [
  'AU',
  'VST2',
  'VST3',
  'MAS',
  'AAX',
  'CLAP',
  'RTAS',
  'TDM',
  'Unknown',
];
const scopes: readonly PluginScope[] = [
  'User',
  'System',
  'Application',
  'Network',
  'Custom',
];
const architectures: readonly Architecture[] = [
  'Apple Silicon',
  'Intel',
  'Universal',
  'Legacy',
  'Unknown',
];

interface Snapshot {
  version: 1;
  scannedAt: string;
  inventory: InventorySummary;
}
interface ParentIdentity {
  path: string;
  dev: number;
  ino: number;
}

function invalid(reason: string): never {
  throw new Error(`Invalid inventory cache: ${reason}`);
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return invalid('expected an object');
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  if (typeof value !== 'string' || value.length > MAX_STRING)
    return invalid('invalid or oversized text');
  return value;
}

function nullableText(value: unknown): string | null {
  return value === null ? null : text(value);
}

function enumeration<T extends string>(
  value: unknown,
  allowed: readonly T[],
): T {
  if (typeof value !== 'string' || !allowed.includes(value as T))
    return invalid('unknown enum value');
  return value as T;
}

function date(value: unknown): string {
  const result = text(value);
  const parsed = new Date(result);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== result)
    return invalid('invalid ISO timestamp');
  return result;
}

function absolute(value: unknown): string {
  const result = text(value);
  if (
    result.includes('\0') ||
    !path.isAbsolute(result) ||
    path.normalize(result) !== result
  )
    return invalid('path must be normalized and absolute');
  return result;
}

// PNGs are data, never paths or URLs to fetch. Validate the bounded canonical
// encoding, CRCs, dimensions and inflated scanlines without Electron or plugins.
function icon(value: unknown): string | null {
  if (value === null) return null;
  if (
    typeof value !== 'string' ||
    value.length > MAX_ICON ||
    !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)
  )
    return invalid('invalid PNG data URL');
  const encoded = value.slice('data:image/png;base64,'.length);
  const png = Buffer.from(encoded, 'base64');
  if (
    png.toString('base64') !== encoded ||
    !png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    return invalid('invalid PNG encoding');
  let offset = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  let ended = false;
  let palette = false;
  let indexed = false;
  const compressed: Buffer[] = [];
  while (offset + 12 <= png.length) {
    const length = png.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > png.length) return invalid('truncated PNG chunk');
    const type = png.toString('ascii', offset + 4, offset + 8);
    let crc = 0xffffffff;
    for (let i = offset + 4; i < end - 4; i++) {
      crc ^= png[i];
      for (let bit = 0; bit < 8; bit++)
        crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    if ((crc ^ 0xffffffff) >>> 0 !== png.readUInt32BE(end - 4))
      return invalid('invalid PNG checksum');
    const body = offset + 8;
    if (offset === 8 && type !== 'IHDR') return invalid('missing PNG header');
    if (type === 'IHDR') {
      if (offset !== 8 || length !== 13) return invalid('invalid PNG header');
      width = png.readUInt32BE(body);
      height = png.readUInt32BE(body + 4);
      const color = png[body + 9];
      channels =
        ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[color] ??
        0;
      indexed = color === 3;
      if (
        width < 1 ||
        width > 64 ||
        height < 1 ||
        height > 64 ||
        png[body + 8] !== 8 ||
        !channels ||
        png[body + 10] !== 0 ||
        png[body + 11] !== 0 ||
        png[body + 12] !== 0
      )
        return invalid('PNG is not a normalized thumbnail');
    } else if (type === 'PLTE') {
      if (palette || compressed.length || !length || length > 768 || length % 3)
        return invalid('invalid PNG palette');
      palette = true;
    } else if (type === 'IDAT') {
      compressed.push(png.subarray(body, body + length));
    } else if (type === 'IEND') {
      if (length || end !== png.length) return invalid('invalid PNG ending');
      ended = true;
      break;
    } else if (!/^[a-z][A-Za-z]{3}$/.test(type)) {
      return invalid('unsupported PNG chunk');
    }
    offset = end;
  }
  if (!ended || !compressed.length || (indexed && !palette))
    return invalid('incomplete PNG');
  const stride = 1 + width * channels;
  const pixels = inflateSync(Buffer.concat(compressed), {
    maxOutputLength: stride * height,
  });
  if (pixels.length !== stride * height) return invalid('invalid PNG pixels');
  for (let row = 0; row < height; row++)
    if (pixels[row * stride] > 4) return invalid('invalid PNG filter');
  return value;
}

function installation(
  value: unknown,
  roots: readonly ScanRoot[],
): PluginInstallation {
  const source = object(value);
  const pluginPath = absolute(source.path);
  const format = enumeration(source.format, formats);
  const scope = enumeration(source.scope, scopes);
  const id = text(source.id);
  if (
    id !== `${format}:${pluginPath}` ||
    !roots.some(
      (root) =>
        root.path === path.dirname(pluginPath) &&
        root.format === format &&
        root.scope === scope &&
        root.extensions.includes(path.extname(pluginPath).toLowerCase()),
    )
  )
    return invalid('installation does not match an allowed scan root');
  if (
    typeof source.apparentSizeBytes !== 'number' ||
    !Number.isFinite(source.apparentSizeBytes) ||
    source.apparentSizeBytes < 0 ||
    (source.signed !== null && typeof source.signed !== 'boolean')
  )
    return invalid('invalid size or signing field');
  const result: PluginInstallation = {
    id,
    name: text(source.name),
    format,
    scope,
    path: pluginPath,
    version: nullableText(source.version),
    vendor: nullableText(source.vendor),
    bundleIdentifier: nullableText(source.bundleIdentifier),
    architecture: enumeration(source.architecture, architectures),
    apparentSizeBytes: source.apparentSizeBytes,
    signed: source.signed,
    confidence: enumeration(source.confidence, ['high', 'medium', 'low']),
    state: enumeration(source.state, ['installed', 'disabled']),
  };
  if (source.iconDataUrl !== undefined)
    result.iconDataUrl = icon(source.iconDataUrl);
  if (source.addedAt !== undefined)
    result.addedAt = source.addedAt === null ? null : date(source.addedAt);
  return result;
}

function summary(value: unknown, roots: readonly ScanRoot[]): InventorySummary {
  const source = object(value);
  if (
    !Array.isArray(source.installations) ||
    source.installations.length > MAX_INSTALLATIONS ||
    !Array.isArray(source.scannedRoots) ||
    source.scannedRoots.length > roots.length ||
    !Array.isArray(source.warnings) ||
    source.warnings.length > MAX_WARNINGS
  )
    return invalid('invalid or oversized arrays');
  // Charge small whitelisted fragments before serializing a potentially huge
  // snapshot. Includes room for the version/date envelope and JSON punctuation.
  let bytes = 256;
  const charge = (item: unknown): void => {
    bytes += Buffer.byteLength(JSON.stringify(item), 'utf8') + 1;
    if (bytes > MAX_BYTES) invalid('serialized snapshot exceeds 64 MiB');
  };
  const scannedRoots: string[] = [];
  const seenRoots = new Set<string>();
  for (const candidate of source.scannedRoots) {
    const root = absolute(candidate);
    if (!roots.some((allowed) => allowed.path === root) || seenRoots.has(root))
      return invalid('unknown or duplicate scan root');
    scannedRoots.push(root);
    seenRoots.add(root);
    charge(root);
  }
  const installations: PluginInstallation[] = [];
  const ids = new Set<string>();
  for (const candidate of source.installations) {
    const item = installation(candidate, roots);
    if (ids.has(item.id)) return invalid('duplicate installation ID');
    ids.add(item.id);
    charge(item);
    installations.push(item);
  }
  const warnings: string[] = [];
  for (const candidate of source.warnings) {
    const warning = text(candidate);
    charge(warning);
    warnings.push(warning);
  }
  return { scannedRoots, installations, warnings };
}

function encode(snapshot: Snapshot): Buffer {
  const buffer = Buffer.from(JSON.stringify(snapshot), 'utf8');
  if (buffer.length > MAX_BYTES)
    return invalid('serialized snapshot exceeds 64 MiB');
  return buffer;
}

function display(snapshot: Snapshot, fromCache: boolean): InventorySummary {
  return {
    scannedRoots: [...snapshot.inventory.scannedRoots],
    installations: snapshot.inventory.installations.map((item) => ({
      ...item,
    })),
    warnings: [...snapshot.inventory.warnings],
    scannedAt: snapshot.scannedAt,
    fromCache,
  };
}

function warning(error: unknown): string {
  const reason = error instanceof Error ? error.message : 'unknown error';
  return `Could not save the inventory cache; this scan may not survive a restart: ${reason}`.slice(
    0,
    MAX_STRING,
  );
}

/**
 * Display-only history, NEVER a filesystem authorization/registration source.
 * The caller serializes all methods under its global scan/mutation lock.
 * Only the fixed cache and exclusive temporary siblings in an existing private,
 * user-owned profile are touched. Plugin paths are validated lexically, not read.
 *
 * Node's path APIs cannot defeat a concurrent same-user process swapping profile
 * ancestors between checks. Parent identity checks and private permissions bound
 * that risk; this is not a defense against a compromised OS account.
 * Failed mutation saves unlink stale cache best-effort. An unwritable filesystem
 * may prevent both saving and invalidation, so persistence cannot be guaranteed.
 */
export class InventorySession {
  private readonly roots: readonly ScanRoot[];
  private parent: ParentIdentity | null = null;
  private loaded = false;
  private snapshot: Snapshot | null = null;

  constructor(
    private readonly directory: string,
    roots: readonly ScanRoot[],
  ) {
    this.roots = roots.map((root) => ({
      ...root,
      extensions: [...root.extensions],
    }));
  }

  async load(): Promise<InventorySummary | null> {
    if (!this.loaded) {
      this.loaded = true;
      let file: fs.FileHandle | undefined;
      try {
        const parent = await this.profile();
        const leaf = path.join(parent.path, FILENAME);
        const before = await fs.lstat(leaf);
        this.regular(before);
        file = await fs.open(
          leaf,
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
        const stat = await file.stat();
        this.regular(stat);
        if (
          before.dev !== stat.dev ||
          before.ino !== stat.ino ||
          !stat.size ||
          stat.size > MAX_BYTES
        )
          return null;
        const bytes = Buffer.alloc(stat.size + 1);
        let length = 0;
        while (length < bytes.length) {
          const result = await file.read(
            bytes,
            length,
            bytes.length - length,
            length,
          );
          if (!result.bytesRead) break;
          length += result.bytesRead;
        }
        if (length !== stat.size) return null;
        const after = await file.stat();
        this.regular(after);
        if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs)
          return null;
        await this.profile();
        const record = object(
          JSON.parse(bytes.subarray(0, length).toString('utf8')),
        );
        if (record.version !== 1) return null;
        this.snapshot = {
          version: 1,
          scannedAt: date(record.scannedAt),
          inventory: summary(record.inventory, this.roots),
        };
      } catch {
        // Absent, unsafe, obsolete and corrupt cache files never block startup.
        this.snapshot = null;
      } finally {
        await file?.close().catch(() => undefined);
      }
    }
    return this.snapshot ? display(this.snapshot, true) : null;
  }

  async recordScan(inventory: InventorySummary): Promise<InventorySummary> {
    let next: Snapshot;
    let bytes: Buffer;
    try {
      next = {
        version: 1,
        scannedAt: new Date().toISOString(),
        inventory: summary(inventory, this.roots),
      };
      bytes = encode(next);
    } catch (error) {
      // Bad caller data must not replace the previous valid memory/disk record.
      return {
        ...inventory,
        fromCache: false,
        cacheWarning: warning(error),
      };
    }
    this.loaded = true;
    this.snapshot = next;
    const result = display(next, false);
    try {
      await this.write(bytes);
    } catch (error) {
      result.cacheWarning = warning(error);
    }
    return result;
  }

  async remove(ids: string[]): Promise<void> {
    await this.load();
    if (
      !this.snapshot ||
      !Array.isArray(ids) ||
      ids.length > MAX_INSTALLATIONS ||
      ids.some((id) => typeof id !== 'string' || id.length > MAX_STRING)
    )
      return;
    const removed = new Set(ids);
    if (
      !this.snapshot.inventory.installations.some((item) =>
        removed.has(item.id),
      )
    )
      return;
    this.snapshot = {
      ...this.snapshot,
      inventory: {
        ...this.snapshot.inventory,
        installations: this.snapshot.inventory.installations.filter(
          (item) => !removed.has(item.id),
        ),
      },
    };
    await this.persistMutation();
  }

  async restore(plugin: PluginInstallation): Promise<void> {
    await this.load();
    if (!this.snapshot) return;
    let inventory: InventorySummary;
    try {
      const item = installation(plugin, this.roots);
      const installations = [...this.snapshot.inventory.installations];
      const index = installations.findIndex(
        (previous) => previous.id === item.id,
      );
      if (index === -1) installations.push(item);
      else installations[index] = item;
      inventory = summary(
        { ...this.snapshot.inventory, installations },
        this.roots,
      );
    } catch {
      // Reject malformed restore metadata before touching the previous snapshot.
      return;
    }
    this.snapshot = { ...this.snapshot, inventory };
    await this.persistMutation();
  }

  async invalidate(): Promise<void> {
    this.loaded = true;
    this.snapshot = null;
    await this.unlinkCache();
  }

  private async persistMutation(): Promise<void> {
    if (!this.snapshot) return;
    try {
      await this.write(encode(this.snapshot));
    } catch {
      // The move already succeeded; stale persisted history is worse than none.
      // Keep the updated valid in-memory display even if both disk actions fail.
      await this.unlinkCache();
    }
  }

  private regular(stat: Stats): void {
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      (process.getuid && stat.uid !== process.getuid())
    )
      invalid('cache leaf is not a private regular file');
  }

  private async profile(): Promise<ParentIdentity> {
    absolute(this.directory);
    const before = await fs.lstat(this.directory);
    if (
      !before.isDirectory() ||
      before.isSymbolicLink() ||
      (before.mode & 0o077) !== 0 ||
      (process.getuid && before.uid !== process.getuid())
    )
      return invalid(
        'profile must be an existing private user-owned directory',
      );
    const canonical = await fs.realpath(this.directory);
    const after = await fs.lstat(canonical);
    if (
      !after.isDirectory() ||
      before.dev !== after.dev ||
      before.ino !== after.ino
    )
      return invalid('profile identity changed');
    if (
      this.parent &&
      (this.parent.path !== canonical ||
        this.parent.dev !== after.dev ||
        this.parent.ino !== after.ino)
    )
      return invalid('profile parent changed');
    this.parent ??= { path: canonical, dev: after.dev, ino: after.ino };
    return this.parent;
  }

  private async writableLeaf(leaf: string): Promise<void> {
    try {
      this.regular(await fs.lstat(leaf));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  private async write(bytes: Buffer): Promise<void> {
    const parent = await this.profile();
    const leaf = path.join(parent.path, FILENAME);
    await this.writableLeaf(leaf);
    const temporary = path.join(
      parent.path,
      `.${FILENAME}.${randomUUID()}.tmp`,
    );
    let file: fs.FileHandle | undefined;
    let created = false;
    try {
      await this.profile();
      file = await fs.open(
        temporary,
        constants.O_WRONLY |
          constants.O_CREAT |
          constants.O_EXCL |
          constants.O_NOFOLLOW,
        0o600,
      );
      created = true;
      this.regular(await file.stat());
      await file.writeFile(bytes);
      await file.sync();
      await file.close();
      file = undefined;
      await this.profile();
      await this.writableLeaf(leaf);
      await fs.rename(temporary, leaf);
      created = false;
      await this.syncParent(parent);
    } finally {
      await file?.close().catch(() => undefined);
      if (created) {
        try {
          await this.profile();
          const stat = await fs.lstat(temporary);
          if (stat.isFile() || stat.isSymbolicLink())
            await fs.unlink(temporary);
        } catch {
          /* Cleanup must never mask the original save failure. */
        }
      }
    }
  }

  private async syncParent(parent: ParentIdentity): Promise<void> {
    await this.profile();
    const directory = await fs.open(
      parent.path,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    try {
      const stat = await directory.stat();
      if (stat.dev !== parent.dev || stat.ino !== parent.ino)
        invalid('profile changed before directory sync');
      await directory.sync();
    } finally {
      await directory.close();
    }
  }

  private async unlinkCache(): Promise<void> {
    try {
      const parent = await this.profile();
      const leaf = path.join(parent.path, FILENAME);
      const stat = await fs.lstat(leaf);
      // unlink the link itself, never follow it or recursively delete anything.
      if (!stat.isFile() && !stat.isSymbolicLink()) return;
      await this.profile();
      await fs.unlink(leaf);
      await this.syncParent(parent);
    } catch {
      /* Best effort only, including unwritable or absent profiles. */
    }
  }
}
