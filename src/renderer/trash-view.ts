import type { PluginInstallation } from '../shared/plugin';
import type {
  TrashMutationResult,
  TrashProgress,
  TrashSummary,
  TrashBatchResult,
} from '../shared/trash';
import { escapeHtml, formatBytes } from './inventory-view';
import { pluginIcon } from './plugin-icons';

interface Hooks {
  isScanning(): boolean;
  setBusy(busy: boolean): void;
  inventoryChanged(
    plugin: PluginInstallation,
    action: 'move' | 'restore',
  ): void;
  showLibrary(): void;
}

const find = <T extends HTMLElement>(selector: string) =>
  document.querySelector<T>(selector)!;

export class TrashView {
  active = false;
  busy = false;
  private summary: TrashSummary = { entries: [], warnings: [] };
  private timer: ReturnType<typeof setInterval> | undefined;
  private started = 0;
  private progress: TrashProgress | null = null;
  private operation = '';

  constructor(private readonly hooks: Hooks) {
    find('#trash-nav').addEventListener('click', () => void this.open());
    find('#empty-trash').addEventListener(
      'click',
      () => void this.mutate('empty'),
    );
    find('#refresh-trash').addEventListener('click', () => void this.refresh());
    find('#trash-list').addEventListener('click', (event) => {
      const button = (event.target as Element).closest<HTMLButtonElement>(
        '[data-restore-id]',
      );
      if (button) void this.mutate('restore', button.dataset.restoreId);
    });
  }

  async initialize(): Promise<void> {
    if (!window.pluginManager?.listTrash) return;
    try {
      this.summary = await window.pluginManager.listTrash();
      this.render();
    } catch (error) {
      find('#trash-count').textContent = '!';
      this.feedback(error, true);
    }
  }

  leave(): boolean {
    if (this.busy) return false;
    this.active = false;
    find('#trash-section').hidden = true;
    find('#trash-nav').classList.remove('active');
    find('#trash-nav').setAttribute('aria-pressed', 'false');
    find('#scan-button').hidden = false;
    find('.filters').hidden = false;
    return true;
  }

  private async open(): Promise<void> {
    if (this.busy) return;
    this.active = true;
    for (const button of document.querySelectorAll<HTMLButtonElement>(
      '[data-format]',
    )) {
      button.classList.remove('active');
      button.setAttribute('aria-pressed', 'false');
    }
    find('#trash-nav').classList.add('active');
    find('#trash-nav').setAttribute('aria-pressed', 'true');
    find('#page-title').textContent = 'Internal Trash';
    find('#status').hidden = true;
    find('#table-section').hidden = true;
    find('#plugin-details').hidden = true;
    find('#scan-warnings').hidden = true;
    find('#scan-error').hidden = true;
    find('#scan-button').hidden = true;
    find('.filters').hidden = true;
    find('#selection-toolbar').hidden = true;
    find('#trash-section').hidden = false;
    this.render();
    await this.refresh();
  }

  private async refresh(): Promise<void> {
    if (this.busy) return;
    find('#operation-notice').hidden = true;
    find('#operation-failures').hidden = true;
    find<HTMLButtonElement>('#refresh-trash').disabled = true;
    find('#trash-state').textContent = 'Reading internal Trash…';
    try {
      if (!window.pluginManager?.listTrash)
        throw new Error('Internal Trash is only available in the desktop app.');
      this.summary = await window.pluginManager.listTrash();
      this.render();
    } catch (error) {
      this.feedback(error, true);
    } finally {
      find<HTMLButtonElement>('#refresh-trash').disabled = false;
    }
  }

  render(): void {
    find('#trash-count').textContent = String(this.summary.entries.length);
    const warnings = find('#trash-warnings');
    warnings.hidden = this.summary.warnings.length === 0;
    warnings.textContent = this.summary.warnings.join('\n');
    find('#trash-list').innerHTML = this.summary.entries
      .map(
        (entry) => `
      <article class="trash-item">
        <div class="trash-item-heading">${pluginIcon(entry.plugin)}<div class="trash-item-name"><h2>${escapeHtml(entry.plugin.name)}</h2><p>${escapeHtml(entry.plugin.format)} · ${formatBytes(entry.plugin.apparentSizeBytes)} · Trashed ${escapeHtml(new Date(entry.trashedAt).toLocaleString())}</p></div><button class="secondary-button file-action" type="button" data-restore-id="${entry.id}" ${!entry.canRestore || this.busy || this.hooks.isScanning() ? 'disabled' : ''}>Restore</button></div>
        <p class="trash-original-path"><span>Original location</span><code>${escapeHtml(entry.plugin.path)}</code></p>
        ${entry.issue ? `<p class="trash-issue">${escapeHtml(entry.issue)}</p>` : ''}
      </article>`,
      )
      .join('');
    find('#trash-empty-state').hidden = this.summary.entries.length > 0;
    find('#trash-state').textContent =
      `${this.summary.entries.length} stored bundle${this.summary.entries.length === 1 ? '' : 's'}`;
    find<HTMLButtonElement>('#empty-trash').disabled =
      this.busy ||
      this.hooks.isScanning() ||
      !this.summary.entries.some((entry) => entry.status !== 'attention');
    if (this.active) {
      const size = this.summary.entries.reduce(
        (total, entry) => total + entry.plugin.apparentSizeBytes,
        0,
      );
      find('#inventory-summary').textContent =
        `${this.summary.entries.length} bundle${this.summary.entries.length === 1 ? '' : 's'} held · ${formatBytes(size)} apparent size`;
      find('#result-count').textContent =
        'Restore before emptying to keep a bundle.';
    }
  }

  async move(plugin: PluginInstallation): Promise<void> {
    await this.mutate('move', plugin.id);
  }

  async moveMany(plugins: PluginInstallation[]): Promise<void> {
    await this.mutate(
      'move-many',
      undefined,
      plugins.map((plugin) => plugin.id),
    );
  }

  private feedback(message: unknown, error = false): void {
    const notice = find('#operation-notice');
    notice.hidden = false;
    notice.classList.toggle('error-notice', error);
    notice.setAttribute('role', error ? 'alert' : 'status');
    notice.textContent =
      message instanceof Error ? message.message : String(message);
  }

  private updateProgress(): void {
    if (!this.busy) return;
    const seconds = Math.floor((performance.now() - this.started) / 1000);
    const elapsed = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    const labels: Record<TrashProgress['phase'], string> = {
      preparing: 'Checking files',
      authorizing: 'Waiting for macOS administrator authorization',
      moving: 'Moving bundle to internal Trash',
      restoring: 'Restoring original location',
      deleting: 'Permanently deleting stored bundles',
      complete: 'Finishing operation',
    };
    const update = this.progress;
    find('#operation-label').textContent = update
      ? labels[update.phase]
      : `${this.operation} — waiting for confirmation`;
    find('#operation-detail').textContent =
      `${update?.currentName ?? (update ? 'Processing confirmed selection' : 'No unconfirmed changes')}${update?.phase === 'authorizing' ? ' · Enter credentials only in the macOS system dialog, or cancel there.' : ''} · ${elapsed} elapsed`;
    const bar = find<HTMLProgressElement>('#operation-progress-bar');
    if (
      !update ||
      update.phase === 'authorizing' ||
      (update.total <= 1 && update.phase !== 'complete')
    )
      bar.removeAttribute('value');
    else {
      bar.max = Math.max(1, update.total);
      bar.value = update.completed;
    }
    find('#operation-count').textContent = update
      ? `${update.completed} / ${update.total} processed`
      : '';
  }

  private async mutate(
    action: 'move' | 'move-many' | 'restore' | 'empty',
    id?: string,
    ids?: string[],
  ): Promise<void> {
    if (this.busy || this.hooks.isScanning()) return;
    this.busy = true;
    this.operation =
      action === 'move' || action === 'move-many'
        ? 'Move to Trash'
        : action === 'restore'
          ? 'Restore plugin'
          : 'Empty Trash';
    this.started = performance.now();
    this.progress = null;
    this.hooks.setBusy(true);
    this.render();
    find('#operation-notice').hidden = true;
    find('#operation-failures').hidden = true;
    find('#operation-failures').textContent = '';
    find('#file-progress').hidden = false;
    this.updateProgress();
    this.timer = setInterval(() => this.updateProgress(), 1000);
    const onProgress = (progress: TrashProgress) => {
      if (!this.busy) return;
      this.progress = progress;
      this.updateProgress();
    };
    try {
      if (!window.pluginManager?.listTrash)
        throw new Error(
          'File operations are only available in the desktop app.',
        );
      if (action === 'move-many') {
        if (!window.pluginManager.moveManyToTrash)
          throw new Error('Restart the desktop app to enable grouped moves.');
        const batch: TrashBatchResult | null =
          await window.pluginManager.moveManyToTrash(ids!, onProgress);
        if (!batch) {
          this.feedback('Cancelled. No files changed.');
          return;
        }
        if (batch.summary) this.summary = batch.summary;
        for (const plugin of batch.moved)
          this.hooks.inventoryChanged(plugin, 'move');
        const problems = find('#operation-failures');
        problems.textContent = [
          ...batch.failures.map((failure) => {
            const delimiter = failure.id.indexOf(':');
            const format = delimiter > 0 ? failure.id.slice(0, delimiter) : '';
            const path = delimiter > 0 ? failure.id.slice(delimiter + 1) : '';
            return `${failure.name}${format ? ` (${format})` : ''}${path ? `\n${path}` : ''}\n${failure.error}`;
          }),
          ...(batch.refreshError ? [batch.refreshError] : []),
          ...(batch.summary?.warnings ?? []),
        ].join('\n');
        problems.hidden = !problems.textContent;
        this.feedback(
          `${batch.moved.length} installation${batch.moved.length === 1 ? '' : 's'} moved to internal Trash; ${batch.failures.length} failed. Nothing was permanently deleted.${batch.failures.length ? ' Failed items remain selected for review.' : ''}`,
          Boolean(batch.failures.length || batch.refreshError),
        );
        return;
      }
      let result: TrashMutationResult | null;
      if (action === 'move')
        result = await window.pluginManager.moveToTrash(id!, onProgress);
      else if (action === 'restore')
        result = await window.pluginManager.restoreFromTrash(id!, onProgress);
      else result = await window.pluginManager.emptyTrash(onProgress);
      if (!result) {
        this.feedback('Cancelled. No files changed.');
        return;
      }
      this.summary = result.summary;
      if (result.plugin && action !== 'empty')
        this.hooks.inventoryChanged(result.plugin, action);
      this.feedback(
        action === 'move'
          ? 'Bundle moved to internal Trash. It can be restored until Trash is emptied.'
          : action === 'restore'
            ? 'Bundle restored to its original location. Reopen or rescan plugins in your DAW if needed.'
            : result.summary.entries.length || result.summary.warnings.length
              ? 'Cleanup finished with retained items. Review the warnings below; do not assume all bundles were deleted.'
              : 'Internal Trash emptied. The stored bundles were permanently deleted.',
      );
    } catch (error) {
      this.feedback(error, true);
      try {
        this.summary = await window.pluginManager.listTrash();
      } catch {
        /* Keep previous state and visible error. */
      }
    } finally {
      clearInterval(this.timer);
      this.timer = undefined;
      this.busy = false;
      find('#file-progress').hidden = true;
      this.hooks.setBusy(false);
      this.render();
      if (!this.active) this.hooks.showLibrary();
    }
  }

  dispose(): void {
    clearInterval(this.timer);
    this.busy = false;
  }
}
