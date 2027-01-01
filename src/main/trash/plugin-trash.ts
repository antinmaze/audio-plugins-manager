import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { PluginInstallation } from '../../shared/plugin';
import type {
  TrashEntry,
  TrashProgress,
  TrashSummary,
  TrashBatchResult,
} from '../../shared/trash';
import type { ScanRoot } from '../inventory/scanner';
import type {
  PrivilegedOperations,
  PrivilegedOperationRequest,
} from './privileged-operations';

interface Identity {
  dev: number;
  ino: number;
}
interface RecordFile {
  version: 1;
  id: string;
  plugin: PluginInstallation;
  identity: Identity;
  trashedAt: string;
  state: 'moving' | 'stored' | 'restoring' | 'deleting';
  reservation?: Identity;
}
interface Candidate {
  plugin: PluginInstallation;
  identity: Identity;
}
type Progress = (progress: TrashProgress) => void;
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const same = (a: Identity, b: Identity) => a.dev === b.dev && a.ino === b.ino;

async function statOrNull(file: string) {
  try {
    return await fs.lstat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function safeDirectory(directory: string): Promise<void> {
  const stat = await fs.lstat(directory);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    (await fs.realpath(directory)) !== path.resolve(directory)
  ) {
    throw new Error(
      'A folder has been replaced or is a symbolic link. Operation refused.',
    );
  }
}

function friendly(error: unknown): Error {
  const code = (error as NodeJS.ErrnoException).code;
  if (
    (error as { administratorAttempted?: boolean }).administratorAttempted &&
    error instanceof Error
  )
    return error;
  if (code === 'EACCES' || code === 'EPERM')
    return new Error(
      'macOS denied access. No administrator escalation was attempted. Check folder permissions and try again.',
    );
  if (code === 'EXDEV')
    return new Error(
      'The plugin and internal Trash are on different volumes. The plugin was not moved; cross-volume copying is not supported.',
    );
  return error instanceof Error
    ? error
    : new Error('The file operation failed.');
}

export class PluginTrash {
  private known = new Map<string, Candidate>();
  private busy = false;
  private administratorUncertainUntil = 0;

  private get authorizationLease(): string {
    return path.join(
      path.dirname(this.directory),
      'administrator-operation.json',
    );
  }

  private async checkAuthorizationLease(): Promise<void> {
    await safeDirectory(path.dirname(this.directory));
    const stat = await statOrNull(this.authorizationLease);
    if (!stat) return;
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.size > 1024 ||
      (stat.mode & 0o7777) !== 0o600 ||
      (process.getuid && stat.uid !== process.getuid())
    )
      throw new Error(
        'Unsafe administrator operation state. Filesystem operations are paused.',
      );
    const handle = await fs.open(
      this.authorizationLease,
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    try {
      if (!same(await handle.stat(), stat))
        throw new Error('Administrator operation state changed.');
      const state = JSON.parse(await handle.readFile('utf8'));
      if (
        state.version !== 1 ||
        !Number.isSafeInteger(state.until) ||
        state.until < 0
      )
        throw new Error('Invalid administrator operation state.');
      if (Date.now() < state.until)
        throw new Error(
          'A previous administrator operation may still be executing. Filesystem operations are paused; keep the app open and retry after its 20-minute safety window.',
        );
    } finally {
      await handle.close();
    }
  }

  private async beginAuthorizationLease(): Promise<Identity> {
    const previous = await statOrNull(this.authorizationLease);
    if (previous) {
      await this.checkAuthorizationLease();
      if (!same(await fs.lstat(this.authorizationLease), previous))
        throw new Error('Administrator operation state changed.');
      await fs.unlink(this.authorizationLease);
    }
    const handle = await fs.open(this.authorizationLease, 'wx', 0o600);
    try {
      await handle.writeFile(
        JSON.stringify({ version: 1, until: Date.now() + 1200000 }),
      );
      await handle.sync();
      const stat = await handle.stat();
      return { dev: stat.dev, ino: stat.ino };
    } finally {
      await handle.close();
    }
  }

  private async endAuthorizationLease(identity: Identity): Promise<void> {
    const stat = await statOrNull(this.authorizationLease);
    if (stat && same(stat, identity)) await fs.unlink(this.authorizationLease);
  }
  private pendingAdministrative:
    | { request: PrivilegedOperationRequest; record: RecordFile }[]
    | null = null;

  constructor(
    private readonly directory: string,
    private readonly roots: readonly ScanRoot[],
    private readonly privileged?: PrivilegedOperations,
  ) {}

  private mayAuthorize(error: unknown): boolean {
    return Boolean(
      this.privileged &&
      ['EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? ''),
    );
  }

  private async authorizeFilesystem(
    action: PrivilegedOperationRequest['action'],
    record: RecordFile,
    onProgress: Progress,
  ): Promise<void> {
    if (!this.privileged)
      throw new Error('Administrator operation support is unavailable.');
    this.validatePlugin(record.plugin);
    const root = path.dirname(record.plugin.path);
    const entry = this.entryDirectory(record.id);
    await safeDirectory(root);
    await safeDirectory(entry);
    const [rootStat, entryStat] = await Promise.all([
      fs.lstat(root),
      fs.lstat(entry),
    ]);
    const request: PrivilegedOperationRequest = {
      version: 1,
      action,
      uid: process.getuid?.() ?? 0,
      format: record.plugin.format,
      scope: record.plugin.scope,
      bundleName: path.basename(record.plugin.path),
      entryId: record.id,
      identity: record.identity,
      rootIdentity: { dev: rootStat.dev, ino: rootStat.ino },
      entryIdentity: { dev: entryStat.dev, ino: entryStat.ino },
    };
    if (this.pendingAdministrative && this.privileged.performBatch) {
      this.pendingAdministrative.push({ request, record });
      throw Object.assign(
        new Error('Protected operation queued for batch authorization.'),
        { code: 'ADMIN_DEFERRED' },
      );
    }
    onProgress({
      phase: 'authorizing',
      completed: 0,
      total: 1,
      currentName: record.plugin.name,
    });
    const lease = await this.beginAuthorizationLease();
    let uncertain = false;
    try {
      await this.privileged.perform(request);
    } catch (error) {
      uncertain =
        typeof (error as { administratorUncertainUntil?: number })
          .administratorUncertainUntil === 'number';
      // The rename/delete may have completed before a transport or sync failure.
      // Reconcile verified filesystem identities, NEVER repeat the privileged
      // request automatically or infer success from the subprocess exit alone.
      try {
        await safeDirectory(entry);
        if (!same(await fs.lstat(entry), request.entryIdentity)) throw error;
        const payload = await statOrNull(path.join(entry, 'payload'));
        if (
          action === 'move' &&
          payload?.isDirectory() &&
          !payload.isSymbolicLink() &&
          same(payload, record.identity)
        )
          return;
        if (action === 'delete' && !payload) return;
        if (action === 'restore' && !payload) {
          const restored = await statOrNull(record.plugin.path);
          if (
            restored?.isDirectory() &&
            !restored.isSymbolicLink() &&
            same(restored, record.identity)
          )
            return;
        }
      } catch {
        /* Preserve original authorization/transport failure. */
      }
      throw error;
    } finally {
      if (!uncertain) await this.endAuthorizationLease(lease);
    }
  }

  private async exclusive<T>(action: () => Promise<T>): Promise<T> {
    await this.checkAuthorizationLease();
    if (Date.now() < this.administratorUncertainUntil)
      throw new Error(
        'The last administrator batch lost its connection before termination could be confirmed. Further filesystem operations are paused for up to 10 minutes; keep the app open and check internal Trash before retrying.',
      );
    if (this.busy) throw new Error('Another Trash operation is still running.');
    this.busy = true;
    try {
      return await action();
    } catch (error) {
      throw friendly(error);
    } finally {
      this.pendingAdministrative = null;
      this.busy = false;
    }
  }

  private async finishAdministrativeBatch(
    onProgress: Progress,
    total: number,
    completed: number,
    succeeded: (record: RecordFile) => Promise<void>,
    failed: (record: RecordFile, error: Error) => void,
  ): Promise<void> {
    const queued = this.pendingAdministrative ?? [];
    // The vault can contain more than one move batch. Keep authorization bounded
    // without abandoning the entire cleanup or issuing additional prompts.
    const pending = queued.slice(0, 1000);
    this.pendingAdministrative = null;
    for (const { record } of queued.slice(1000))
      failed(
        record,
        new Error(
          'Not attempted: one administrator batch is limited to 1,000 protected items. Confirm Empty Trash again for remaining items.',
        ),
      );
    if (!pending.length) return;
    onProgress({
      phase: 'authorizing',
      completed,
      total,
      currentName: `${pending.length} protected installation${pending.length === 1 ? '' : 's'}`,
    });
    let outcomes;
    const lease = await this.beginAuthorizationLease();
    let uncertain = false;
    try {
      outcomes = await this.privileged!.performBatch!(
        pending.map((item) => item.request),
      );
    } catch (error) {
      const uncertainUntil = (error as { administratorUncertainUntil?: number })
        .administratorUncertainUntil;
      if (typeof uncertainUntil === 'number' && Number.isFinite(uncertainUntil))
        uncertain = true;
      if (typeof uncertainUntil === 'number' && Number.isFinite(uncertainUntil))
        this.administratorUncertainUntil = Math.max(
          this.administratorUncertainUntil,
          uncertainUntil,
        );
      outcomes = pending.map(({ request }) => ({
        entryId: request.entryId,
        action: request.action,
        ok: false,
        code: (error as NodeJS.ErrnoException).code ?? 'AUTH_FAILED',
        message: friendly(error).message,
      }));
    } finally {
      if (!uncertain) await this.endAuthorizationLease(lease);
    }
    for (const [index, { record, request }] of pending.entries()) {
      const outcome = outcomes[index];
      try {
        await safeDirectory(this.entryDirectory(record.id));
        if (
          !same(
            await fs.lstat(this.entryDirectory(record.id)),
            request.entryIdentity,
          )
        )
          throw new Error('The stored entry changed. Operation refused.');
        const payload = await this.payload(record);
        const committed =
          request.action === 'move' ? Boolean(payload) : !payload;
        if (!committed)
          throw Object.assign(
            new Error(
              outcome?.message ??
                'Administrator batch outcome unavailable. Check internal Trash.',
            ),
            {
              code: outcome?.code ?? 'AUTH_FAILED',
              administratorAttempted: true,
            },
          );
        await succeeded(record);
      } catch (error) {
        failed(record, friendly(error));
      }
    }
  }

  private validatePlugin(plugin: PluginInstallation): void {
    if (
      !plugin ||
      typeof plugin.path !== 'string' ||
      typeof plugin.name !== 'string' ||
      typeof plugin.format !== 'string'
    )
      throw new Error('Invalid plugin record.');
    const root = this.roots.find(
      (item) =>
        item.path === path.dirname(plugin.path) &&
        item.format === plugin.format &&
        item.scope === plugin.scope,
    );
    if (
      !root ||
      path.resolve(plugin.path) !== plugin.path ||
      !root.extensions.includes(path.extname(plugin.path).toLowerCase()) ||
      plugin.id !== `${plugin.format}:${plugin.path}`
    ) {
      throw new Error(
        'Only scanned bundles directly inside supported plugin folders can be moved.',
      );
    }
  }

  async registerInventory(plugins: PluginInstallation[]): Promise<void> {
    const known = new Map<string, Candidate>();
    for (const plugin of plugins) {
      try {
        this.validatePlugin(plugin);
        await safeDirectory(path.dirname(plugin.path));
        const stat = await fs.lstat(plugin.path);
        if (stat.isDirectory() && !stat.isSymbolicLink())
          known.set(plugin.id, {
            plugin: structuredClone(plugin),
            identity: { dev: stat.dev, ino: stat.ino },
          });
      } catch {
        /* An unsafe/unavailable bundle remains visible, but cannot be moved. */
      }
    }
    this.known = known;
  }

  getCandidate(id: string): PluginInstallation {
    const candidate = this.known.get(id);
    if (!candidate)
      throw new Error(
        'This bundle is unavailable or not in the latest scan. Scan again before moving it.',
      );
    return structuredClone(candidate.plugin);
  }

  private async init(): Promise<void> {
    await safeDirectory(path.dirname(this.directory));
    try {
      await fs.mkdir(this.directory, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    await safeDirectory(this.directory);
  }

  private entryDirectory(id: string): string {
    if (!uuid.test(id)) throw new Error('Invalid Trash item identifier.');
    return path.join(this.directory, id);
  }

  private async write(record: RecordFile): Promise<void> {
    const directory = this.entryDirectory(record.id);
    await safeDirectory(directory);
    const temporary = path.join(directory, `record-${randomUUID()}.tmp`);
    const handle = await fs.open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(JSON.stringify(record));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(temporary, path.join(directory, 'record.json'));
    // Persist the journal before the bundle is renamed or deleted.
    const folder = await fs.open(directory, constants.O_RDONLY);
    try {
      await folder.sync();
    } finally {
      await folder.close();
    }
  }

  private async read(id: string): Promise<RecordFile> {
    const directory = this.entryDirectory(id);
    await safeDirectory(directory);
    const handle = await fs.open(
      path.join(directory, 'record.json'),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    let record: RecordFile;
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > 256 * 1024)
        throw new Error('Invalid Trash journal.');
      record = JSON.parse(await handle.readFile('utf8'));
    } finally {
      await handle.close();
    }
    const identity = record?.identity;
    if (
      record?.version !== 1 ||
      record.id !== id ||
      !identity ||
      !Number.isSafeInteger(identity.dev) ||
      !Number.isSafeInteger(identity.ino) ||
      typeof record.trashedAt !== 'string' ||
      !Number.isFinite(Date.parse(record.trashedAt)) ||
      !['moving', 'stored', 'restoring', 'deleting'].includes(record.state)
    )
      throw new Error('Invalid Trash journal.');
    this.validatePlugin(record.plugin);
    return record;
  }

  private async payload(record: RecordFile) {
    const stat = await statOrNull(
      path.join(this.entryDirectory(record.id), 'payload'),
    );
    if (
      stat &&
      (!stat.isDirectory() ||
        stat.isSymbolicLink() ||
        !same(stat, record.identity))
    )
      throw new Error('Stored bundle has changed. Operation refused.');
    return stat;
  }

  private async removeJournal(record: RecordFile): Promise<void> {
    const directory = this.entryDirectory(record.id);
    await fs.unlink(path.join(directory, 'record.json'));
    // Never recursively remove an entry directory or unknown files in the vault.
    try {
      await fs.rmdir(directory);
    } catch {
      /* Unexpected extra files are retained. */
    }
  }

  private async snapshot(): Promise<TrashSummary> {
    await this.init();
    const entries: TrashEntry[] = [];
    const warnings: string[] = [];
    for (const item of await fs.readdir(this.directory, {
      withFileTypes: true,
    })) {
      if (
        !item.isDirectory() ||
        item.isSymbolicLink() ||
        !uuid.test(item.name)
      ) {
        warnings.push(
          'An unrecognized Trash item was preserved and will not be cleaned automatically.',
        );
        continue;
      }
      try {
        const record = await this.read(item.name);
        const payload = await this.payload(record);
        if (
          !payload &&
          (record.state === 'moving' || record.state === 'restoring')
        ) {
          const origin = await statOrNull(record.plugin.path);
          if (origin && same(origin, record.identity)) {
            await this.removeJournal(record);
            continue;
          }
        }
        if (!payload && record.state === 'deleting') {
          await this.removeJournal(record);
          continue;
        }
        const issue =
          record.state === 'deleting'
            ? 'Cleanup was interrupted. Restoration is unavailable; retry Empty Trash.'
            : !payload
              ? 'The stored bundle is missing. This record was preserved for recovery.'
              : null;
        entries.push({
          id: record.id,
          plugin: record.plugin,
          trashedAt: record.trashedAt,
          status:
            record.state === 'deleting'
              ? 'deleting'
              : issue
                ? 'attention'
                : 'stored',
          canRestore: Boolean(payload) && record.state !== 'deleting',
          issue,
        });
      } catch {
        warnings.push(
          `Trash item ${item.name} could not be verified and was preserved. No files in this item will be deleted.`,
        );
      }
    }
    entries.sort((a, b) => b.trashedAt.localeCompare(a.trashedAt));
    return { entries, warnings };
  }

  list(): Promise<TrashSummary> {
    return this.exclusive(() => this.snapshot());
  }

  private async moveOne(
    id: string,
    onProgress: Progress,
  ): Promise<PluginInstallation> {
    const candidate = this.known.get(id);
    if (!candidate) throw new Error('Scan this plugin again before moving it.');
    const plugin = candidate.plugin;
    onProgress({
      phase: 'preparing',
      completed: 0,
      total: 1,
      currentName: plugin.name,
    });
    this.validatePlugin(plugin);
    await safeDirectory(path.dirname(plugin.path));
    const source = await fs.lstat(plugin.path);
    if (
      !source.isDirectory() ||
      source.isSymbolicLink() ||
      !same(source, candidate.identity)
    )
      throw new Error(
        'The plugin has changed since the scan. Scan again; no files were moved.',
      );
    await this.init();
    const record: RecordFile = {
      version: 1,
      id: randomUUID(),
      plugin,
      identity: candidate.identity,
      trashedAt: new Date().toISOString(),
      state: 'moving',
    };
    const directory = this.entryDirectory(record.id);
    await fs.mkdir(directory, { mode: 0o700 });
    await this.write(record);
    onProgress({
      phase: 'moving',
      completed: 0,
      total: 1,
      currentName: plugin.name,
    });
    try {
      await fs.rename(plugin.path, path.join(directory, 'payload'));
    } catch (error) {
      if (!this.mayAuthorize(error)) throw error;
      await this.authorizeFilesystem('move', record, onProgress);
    }
    this.known.delete(id);
    record.state = 'stored';
    try {
      await this.write(record);
    } catch {
      /* The durable moving journal already permits recovery. */
    }
    return structuredClone(plugin);
  }

  async move(
    id: string,
    onProgress: Progress = () => {},
  ): Promise<TrashSummary> {
    return this.exclusive(async () => {
      const plugin = await this.moveOne(id, onProgress);
      const result = await this.snapshot();
      onProgress({
        phase: 'complete',
        completed: 1,
        total: 1,
        currentName: plugin.name,
      });
      return result;
    });
  }

  async moveMany(
    ids: string[],
    onProgress: Progress = () => {},
  ): Promise<TrashBatchResult> {
    return this.exclusive(async () => {
      if (
        !Array.isArray(ids) ||
        !ids.length ||
        ids.length > 1000 ||
        ids.some((id) => typeof id !== 'string' || !id || id.length > 4096)
      )
        throw new Error('Select between 1 and 1000 valid plugin identifiers.');
      const uniqueIds = [...new Set(ids)];
      const moved: PluginInstallation[] = [];
      const failures: TrashBatchResult['failures'] = [];
      // Establish vault access before starting the first individual mutation.
      await this.init();
      if (this.privileged?.performBatch) this.pendingAdministrative = [];
      let attempted = 0;
      for (const [index, id] of uniqueIds.entries()) {
        attempted = index + 1;
        const name = this.known.get(id)?.plugin.name ?? id;
        try {
          const plugin = await this.moveOne(id, (update) =>
            onProgress({
              ...update,
              completed: index,
              total: uniqueIds.length,
            }),
          );
          moved.push(plugin);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ADMIN_DEFERRED') {
            onProgress({
              phase: 'moving',
              completed: index + 1,
              total: uniqueIds.length,
              currentName: name,
            });
            continue;
          }
          failures.push({ id, name, error: friendly(error).message });
          if (
            ['AUTH_CANCELLED', 'AUTH_TIMEOUT', 'AUTH_FAILED'].includes(
              (error as NodeJS.ErrnoException).code ?? '',
            )
          ) {
            for (const remaining of uniqueIds.slice(index + 1))
              failures.push({
                id: remaining,
                name: this.known.get(remaining)?.plugin.name ?? remaining,
                error:
                  'Not attempted because administrator authorization was cancelled or unavailable. No additional authorization request was made.',
              });
            break;
          }
        }
        // Count actual attempts, not successes; the returned result distinguishes both.
        onProgress({
          phase: 'moving',
          completed: index + 1,
          total: uniqueIds.length,
          currentName: name,
        });
      }
      await this.finishAdministrativeBatch(
        onProgress,
        uniqueIds.length,
        attempted,
        async (record) => {
          this.known.delete(record.plugin.id);
          record.state = 'stored';
          await this.write(record).catch(() => undefined);
          moved.push(structuredClone(record.plugin));
        },
        (record, error) =>
          failures.push({
            id: record.plugin.id,
            name: record.plugin.name,
            error: error.message,
          }),
      );
      moved.sort((a, b) => uniqueIds.indexOf(a.id) - uniqueIds.indexOf(b.id));
      failures.sort(
        (a, b) => uniqueIds.indexOf(a.id) - uniqueIds.indexOf(b.id),
      );
      let summary: TrashSummary | null = null;
      let refreshError: string | null = null;
      try {
        summary = await this.snapshot();
      } catch (error) {
        refreshError = `Moves finished, but internal Trash could not be refreshed: ${friendly(error).message}`;
      }
      onProgress({
        phase: 'complete',
        completed: attempted,
        total: uniqueIds.length,
        currentName: null,
      });
      return { summary, moved, failures, refreshError };
    });
  }

  async restore(
    id: string,
    onProgress: Progress = () => {},
  ): Promise<{ summary: TrashSummary; plugin: PluginInstallation }> {
    return this.exclusive(async () => {
      await this.init();
      const record = await this.read(id);
      if (record.state === 'deleting')
        throw new Error(
          'Cleanup has already started for this bundle. It cannot be restored.',
        );
      if (!(await this.payload(record)))
        throw new Error(
          'The stored bundle is missing. No original files were changed.',
        );
      const destination = record.plugin.path;
      await safeDirectory(path.dirname(destination));
      onProgress({
        phase: 'preparing',
        completed: 0,
        total: 1,
        currentName: record.plugin.name,
      });
      let reservation = await statOrNull(destination);
      let privilegedRestore = false;
      if (reservation) {
        if (
          !record.reservation ||
          !reservation.isDirectory() ||
          reservation.isSymbolicLink() ||
          !same(reservation, record.reservation) ||
          (await fs.readdir(destination)).length
        )
          throw new Error(
            'The original location is already occupied. Nothing was overwritten. Move the conflicting installation yourself before restoring.',
          );
      } else {
        // Atomic mkdir reserves the exact destination. Never rename over a
        // pre-existing file/bundle, including an empty directory or symlink.
        try {
          await fs.mkdir(destination, { mode: 0o700 });
          reservation = await fs.lstat(destination);
        } catch (error) {
          if (!this.mayAuthorize(error)) throw error;
          privilegedRestore = true;
        }
      }
      record.state = 'restoring';
      if (reservation)
        record.reservation = { dev: reservation.dev, ino: reservation.ino };
      else delete record.reservation;
      try {
        await this.write(record);
        if (privilegedRestore) {
          await this.authorizeFilesystem('restore', record, onProgress);
        } else {
          const current = await fs.lstat(destination);
          if (
            !record.reservation ||
            !same(current, record.reservation) ||
            (await fs.readdir(destination)).length
          )
            throw new Error(
              'The restore destination changed. Operation refused.',
            );
          onProgress({
            phase: 'restoring',
            completed: 0,
            total: 1,
            currentName: record.plugin.name,
          });
          try {
            await fs.rename(
              path.join(this.entryDirectory(id), 'payload'),
              destination,
            );
          } catch (error) {
            if (!this.mayAuthorize(error)) throw error;
            // Remove only our verified empty reservation before the exclusive
            // native rename, which never replaces an existing destination.
            const current = await fs.lstat(destination);
            if (
              !record.reservation ||
              !same(current, record.reservation) ||
              (await fs.readdir(destination)).length
            )
              throw new Error(
                'The restore destination changed. Operation refused.',
              );
            await fs.rmdir(destination);
            delete record.reservation;
            await this.write(record);
            await this.authorizeFilesystem('restore', record, onProgress);
          }
        }
      } catch (error) {
        const current = await statOrNull(destination);
        if (
          current &&
          record.reservation &&
          same(current, record.reservation)
        ) {
          try {
            await fs.rmdir(destination);
          } catch {
            /* Never recursively remove the destination. */
          }
        }
        throw error;
      }
      this.known.set(record.plugin.id, {
        plugin: record.plugin,
        identity: record.identity,
      });
      try {
        await this.removeJournal(record);
      } catch {
        /* The restoring journal is reconciled on the next list. */
      }
      const summary = await this.snapshot();
      onProgress({
        phase: 'complete',
        completed: 1,
        total: 1,
        currentName: record.plugin.name,
      });
      return { summary, plugin: record.plugin };
    });
  }

  async empty(
    ids: string[],
    onProgress: Progress = () => {},
  ): Promise<TrashSummary> {
    return this.exclusive(async () => {
      await this.init();
      const warnings: string[] = [];
      const uniqueIds = [...new Set(ids)];
      if (this.privileged?.performBatch) this.pendingAdministrative = [];
      let attempted = 0;
      for (const [index, id] of uniqueIds.entries()) {
        attempted = index + 1;
        try {
          const record = await this.read(id);
          const payload = await this.payload(record);
          if (!payload && record.state !== 'deleting')
            throw new Error('Stored bundle is missing; journal retained.');
          onProgress({
            phase: 'deleting',
            completed: index,
            total: uniqueIds.length,
            currentName: record.plugin.name,
          });
          record.state = 'deleting';
          await this.write(record);
          if (payload) {
            try {
              await fs.rm(path.join(this.entryDirectory(id), 'payload'), {
                recursive: true,
              });
            } catch (error) {
              if (!this.mayAuthorize(error)) throw error;
              await this.authorizeFilesystem('delete', record, onProgress);
            }
          }
          await this.removeJournal(record);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ADMIN_DEFERRED') {
            onProgress({
              phase: 'deleting',
              completed: index + 1,
              total: uniqueIds.length,
              currentName: null,
            });
            continue;
          }
          warnings.push(`Item ${id}: ${friendly(error).message}`);
          if (
            ['AUTH_CANCELLED', 'AUTH_TIMEOUT', 'AUTH_FAILED'].includes(
              (error as NodeJS.ErrnoException).code ?? '',
            )
          ) {
            warnings.push(
              'Cleanup stopped. Remaining items were not attempted; no additional authorization request was made.',
            );
            break;
          }
        }
        onProgress({
          phase: 'deleting',
          completed: index + 1,
          total: uniqueIds.length,
          currentName: null,
        });
      }
      await this.finishAdministrativeBatch(
        onProgress,
        uniqueIds.length,
        attempted,
        (record) => this.removeJournal(record),
        (record, error) => warnings.push(`Item ${record.id}: ${error.message}`),
      );
      const summary = await this.snapshot();
      summary.warnings.push(...warnings);
      onProgress({
        phase: 'complete',
        completed: attempted,
        total: uniqueIds.length,
        currentName: null,
      });
      return summary;
    });
  }
}
