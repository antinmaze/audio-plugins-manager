import './index.css';
import { APPLICATION_NAME } from './shared/application-name';
import { restoreThenRefreshInventory } from './renderer/inventory-startup';
import type {
  InventoryScanProgress,
  InventorySummary,
  PluginInstallation,
} from './shared/plugin';
import {
  escapeHtml,
  filterInstallations,
  formatBytes,
  formatAddedDate,
  type InventoryFilters,
  type SortColumn,
} from './renderer/inventory-view';
import {
  formatIcon,
  pluginIcon,
  rejectPluginArtwork,
} from './renderer/plugin-icons';
import { TrashView } from './renderer/trash-view';
import {
  inventoryInteractionState,
  PluginSelection,
} from './renderer/plugin-selection';
import {
  loadInventoryPreferences,
  saveInventoryPreferences,
} from './renderer/inventory-preferences';

const paths = {
  library:
    '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M8 9v11"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
  scan: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6.1 7a7 7 0 0 1 11.6-1L20 9M4 15l2.3 3A7 7 0 0 0 17.9 17"/>',
  arrow: '<path d="M12 5v14m-5-5 5 5 5-5"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10H3Z"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v1"/>',
  sliders:
    '<path d="M5 3v5m0 5v8M12 3v10m0 5v3M19 3v2m0 5v11M2 8h6m1 10h6m1-13h6"/>',
  trash: '<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>',
} as const;

function icon(name: keyof typeof paths, className = ''): string {
  return `<svg class="icon ${className}" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
}

const formats = [
  ['AU', 'Audio Units'],
  ['VST3', 'VST3'],
  ['VST2', 'VST2'],
  ['AAX', 'AAX'],
  ['CLAP', 'CLAP'],
] as const;

const columns: [SortColumn, string][] = [
  ['name', 'Plugin'],
  ['format', 'Format'],
  ['version', 'Version'],
  ['architecture', 'Architecture'],
  ['addedAt', 'Date added'],
  ['apparentSizeBytes', 'Size'],
];

document.querySelector<HTMLElement>('#app')!.innerHTML = `
  <div class="titlebar"><span>${APPLICATION_NAME}</span></div>
  <aside class="sidebar" aria-label="Library navigation">
    <div class="brand">${icon('sliders')}<span>AudioPlugins<strong>Manager</strong></span></div>
    <nav aria-label="Plugin formats">
      <p class="section-label">Library</p>
      <button class="nav-item active" type="button" data-format="all" aria-pressed="true">
        ${icon('library')}<span>All plugins</span><span class="nav-count" data-count="all">—</span>
      </button>
      <p class="section-label formats-label">Formats</p>
      ${formats
        .map(
          ([format, label]) => `
        <button class="nav-item" type="button" data-format="${format}" aria-pressed="false">
          ${formatIcon(format)}<span>${label}</span><span class="nav-count" data-count="${format}">—</span>
        </button>
      `,
        )
        .join('')}
      <p class="section-label formats-label">Storage</p>
      <button id="trash-nav" class="nav-item" type="button" aria-pressed="false">${icon('trash')}<span>Internal Trash</span><span id="trash-count" class="nav-count">—</span></button>
    </nav>
    <div class="sidebar-note">${icon('info')}<p>Scanning never changes files.<span>Removed bundles can be restored until internal Trash is emptied.</span></p></div>
    <div class="sidebar-footer"><span class="local-indicator" aria-hidden="true"></span>On this Mac</div>
  </aside>

  <main class="content">
    <header class="toolbar">
      <div><h1 id="page-title">All plugins</h1><p id="inventory-summary" class="inventory-summary">Audio Units, VST, AAX and CLAP on this Mac</p></div>
      <button id="scan-button" class="primary-button" type="button">${icon('scan')}<span>Scan this Mac</span></button>
    </header>

    <section class="filters" aria-label="Plugin filters">
      <label class="search-field">${icon('search')}<span class="sr-only">Search plugins</span><input id="search" type="search" placeholder="Search plugins…" autocomplete="off" spellcheck="false" /><kbd aria-hidden="true">⌘ F</kbd></label>
      <label class="scope-field"><span class="sr-only">Installation location</span><select id="scope-filter"><option value="all">All locations</option><option value="System">System</option><option value="User">User</option></select></label>
      <label class="date-filter-field"><span>Date added</span><select id="date-filter"><option value="all">Any date</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="365">Last 365 days</option><option value="custom">Custom range…</option><option value="unknown">Not available</option></select></label>
      <div id="date-range" class="date-range" hidden><label>From <input id="added-from" type="date" /></label><label>To <input id="added-to" type="date" /></label></div>
      <p id="date-range-error" class="filter-hint date-range-error" role="alert" hidden>The start date must be on or before the end date.</p>
    </section>

    <section id="selection-toolbar" class="selection-toolbar" aria-label="Selected plugins" hidden><span id="selection-count" role="status">0 selected</span><span class="selection-help">Only selected installations are moved.</span><button id="clear-selection" class="secondary-button" type="button">Clear selection</button><button id="trash-selected" class="danger-button file-action" type="button" disabled>Move selected to Trash…</button></section>
    <section id="scan-progress" class="scan-progress" aria-label="Scan progress" hidden>
      <div class="progress-overview"><strong id="progress-label">Discovering plugin folders</strong><span id="progress-count" class="mono"></span></div>
      <progress id="progress-bar" aria-label="Plugin scan progress" max="1"></progress>
      <div class="progress-context"><span id="progress-detail"></span><span id="progress-elapsed" class="mono">0:00 elapsed</span></div>
    </section>
    <section id="file-progress" class="scan-progress" aria-label="File operation progress" hidden><div class="progress-overview"><strong id="operation-label"></strong><span id="operation-count" class="mono"></span></div><progress id="operation-progress-bar" aria-label="File operation progress" max="1"></progress><p id="operation-detail" class="operation-detail" role="status"></p></section>
    <div id="operation-notice" class="notice" role="status" hidden></div>
    <pre id="operation-failures" class="notice error-notice operation-failures" aria-label="File operation issues" hidden></pre>
    <div id="scan-error" class="notice error-notice" role="alert" hidden></div>
    <details id="scan-warnings" class="scan-warnings" hidden><summary id="warnings-summary"></summary><ul id="warnings-list"></ul></details>

    <div class="inventory-body">
      <section id="status" class="status-panel" aria-labelledby="status-title">
        <div id="status-mark" class="status-mark">${icon('library')}</div>
        <h2 id="status-title">Your plugins will appear here</h2>
        <p id="status-description" class="status-description">Choose “Scan this Mac” to read the plugins in your audio folders. No plugins are loaded and no files are changed.</p>
        <button id="status-action" class="secondary-button" type="button" hidden>${icon('scan')}<span>Scan again</span></button>
        <div id="scan-locations" class="scan-locations"><div>${icon('folder')}<span>Standard plugin folders</span></div><code>/Library/Audio/Plug-Ins</code><span class="location-caption">Also checks your user Library and Avid folders.</span></div>
      </section>

      <section id="table-section" class="table-section" aria-label="Installed plugins" hidden>
        <table><colgroup><col class="selection-column" /><col class="name-column" /><col class="format-column" /><col class="version-column" /><col class="architecture-column" /><col class="added-column" /><col class="size-column" /></colgroup><thead><tr><th class="selection-cell" scope="col"><input id="select-all-plugins" type="checkbox" aria-label="Select all filtered plugins" /></th>${columns.map(([key, label]) => `<th scope="col" data-column="${key}"${key === 'name' ? ' aria-sort="ascending"' : ''}><button type="button" data-sort="${key}">${label}${icon('arrow')}</button></th>`).join('')}</tr></thead><tbody id="plugin-list"></tbody></table>
      </section>

      <aside id="plugin-details" class="plugin-details" aria-labelledby="details-name" hidden></aside>
      <section id="trash-section" class="trash-section" aria-label="Internal Trash" hidden>
        <div class="trash-toolbar"><div><h2>Removed bundles</h2><p id="trash-state" role="status">Reading internal Trash…</p></div><div class="trash-toolbar-actions"><button id="refresh-trash" class="secondary-button" type="button">Refresh</button><button id="empty-trash" class="danger-button file-action" type="button" disabled>Empty Trash…</button></div></div>
        <p class="trash-explanation">Bundles here are outside your plugin folders. Restore moves a bundle back to its exact original path without replacing an existing installation. Emptying is permanent — this is not the macOS Trash.</p>
        <p id="trash-warnings" class="notice error-notice" role="alert" hidden></p>
        <div id="trash-list"></div><div id="trash-empty-state" class="trash-empty-state"><h2>No removed plugins</h2><p>Bundles you move from the library will appear here. They remain restorable until you empty internal Trash.</p></div>
      </section>
    </div>

    <footer class="statusbar"><span id="result-count" role="status">No scan yet</span><span id="scan-status" role="status">Read-only inventory</span></footer>
  </main>
`;

function element<T extends HTMLElement>(selector: string): T {
  return document.querySelector<T>(selector)!;
}

const scanButton = element<HTMLButtonElement>('#scan-button');
const searchInput = element<HTMLInputElement>('#search');
const scopeFilter = element<HTMLSelectElement>('#scope-filter');
const dateFilter = element<HTMLSelectElement>('#date-filter');
const addedFrom = element<HTMLInputElement>('#added-from');
const addedTo = element<HTMLInputElement>('#added-to');
const statusPanel = element('#status');
const statusAction = element<HTMLButtonElement>('#status-action');
const tableSection = element('#table-section');
const pluginList = element<HTMLTableSectionElement>('#plugin-list');
const detailsPanel = element('#plugin-details');
const errorNotice = element('#scan-error');
const scanStatus = element('#scan-status');
const progressPanel = element('#scan-progress');
const progressBar = element<HTMLProgressElement>('#progress-bar');
const progressLabel = element('#progress-label');
const progressCount = element('#progress-count');
const progressDetail = element('#progress-detail');
const progressElapsed = element('#progress-elapsed');
const selectAll = element<HTMLInputElement>('#select-all-plugins');
const trashSelected = element<HTMLButtonElement>('#trash-selected');
const clearSelection = element<HTMLButtonElement>('#clear-selection');
const selection = new PluginSelection();

let inventory: InventorySummary | null = null;
let scanning = false;
let backgroundScan = false;
let startupRefreshPending = false;
let scanHasStarted = false;
let disposed = false;
let loadingSession = true;
let selectedId: string | null = null;
let lastScan: Date | null = null;
let lastScanDuration = '';
let scanStartedAt = 0;
let progressTimer: ReturnType<typeof setInterval> | undefined;
let scanProgress: InventoryScanProgress | null = null;
const filters: InventoryFilters = {
  search: '',
  format: 'all',
  scope: 'all',
  sort: 'name',
  direction: 'ascending',
  dateAdded: 'all',
  addedFrom: '',
  addedTo: '',
};
try {
  Object.assign(filters, loadInventoryPreferences(window.localStorage) ?? {});
} catch {
  // Storage may be unavailable; an empty session still works normally.
}
searchInput.value = filters.search;
searchInput.maxLength = 512;
scopeFilter.value = filters.scope;
dateFilter.value = filters.dateAdded ?? 'all';
addedFrom.value = filters.addedFrom ?? '';
addedTo.value = filters.addedTo ?? '';
element('#date-range').hidden = filters.dateAdded !== 'custom';

function saveViewPreferences(): void {
  try {
    saveInventoryPreferences(window.localStorage, filters);
  } catch {
    /* Optional storage. */
  }
}

function inventoryAccess(): { canSelect: boolean; canMove: boolean } {
  return inventoryInteractionState({
    hasInventory: inventory !== null,
    fromCache: inventory?.fromCache === true,
    loadingSession,
    scanning,
    backgroundScan,
    busy: trashView.busy,
  });
}

function canMoveInventory(): boolean {
  return inventoryAccess().canMove;
}
function canSelectInventory(): boolean {
  return inventoryAccess().canSelect;
}

const trashView = new TrashView({
  isScanning: () => scanning,
  setBusy: (busy) => {
    scanButton.disabled = busy || scanning || loadingSession;
    for (const button of document.querySelectorAll<HTMLButtonElement>(
      '.nav-item, .file-action',
    ))
      button.disabled = busy || scanning;
    for (const control of document.querySelectorAll<
      HTMLInputElement | HTMLSelectElement
    >('.filters input, .filters select, .plugin-select, #select-all-plugins'))
      control.disabled = busy || scanning;
    clearSelection.disabled = busy || scanning;
    updateSelectionControls(busy || (scanning && !backgroundScan));
    if (!busy && startupRefreshPending)
      queueMicrotask(() => void startStartupRefresh());
  },
  inventoryChanged: (plugin, action) => {
    if (!inventory) return;
    inventory.installations = inventory.installations.filter(
      (item) => item.id !== plugin.id,
    );
    if (action === 'restore') inventory.installations.push(plugin);
    if (action === 'move') selection.remove(plugin.id);
    for (const count of document.querySelectorAll<HTMLElement>(
      '[data-count]',
    )) {
      count.textContent = String(
        count.dataset.count === 'all'
          ? inventory.installations.length
          : inventory.installations.filter(
              (item) => item.format === count.dataset.count,
            ).length,
      );
    }
    selectedId = null;
    detailsPanel.hidden = true;
  },
  showLibrary: () => setFormat(filters.format),
});
void trashView.initialize();

function visiblePlugins(): PluginInstallation[] {
  return inventory ? filterInstallations(inventory.installations, filters) : [];
}

function updateSelectionControls(
  busy = (scanning && !backgroundScan) || trashView.busy,
): void {
  const moveDisabled = busy || !canMoveInventory();
  const selectionDisabled = busy || !canSelectInventory();
  const visible = visiblePlugins();
  const state = selection.state(visible.map((plugin) => plugin.id));
  selectAll.checked = state.checked;
  selectAll.indeterminate = state.indeterminate;
  selectAll.disabled = selectionDisabled || visible.length === 0;
  element('#selection-toolbar').hidden =
    selection.size === 0 || trashView.active;
  element('#selection-count').textContent = `${selection.size} selected`;
  trashSelected.disabled =
    moveDisabled || selection.size === 0 || selection.size > 1000;
  element('.selection-help').textContent = backgroundScan
    ? 'Updating inventory. Moving is available after validation finishes.'
    : inventory?.fromCache
      ? 'Rescan to validate files before moving the selection.'
      : 'Only selected installations are moved.';
  trashSelected.textContent =
    selection.size > 1000
      ? 'Select at most 1000 at a time'
      : 'Move selected to Trash…';
  clearSelection.disabled = busy;
  for (const checkbox of pluginList.querySelectorAll<HTMLInputElement>(
    '.plugin-select',
  )) {
    const plugin = visible[Number(checkbox.dataset.selectIndex)];
    checkbox.checked = Boolean(plugin && selection.has(plugin.id));
    checkbox.disabled = selectionDisabled;
    checkbox.closest('tr')?.classList.toggle('is-checked', checkbox.checked);
  }
  const moveButton = element<HTMLButtonElement>('#move-plugin-trash');
  if (moveButton) moveButton.disabled = moveDisabled;
}

function elapsedScanTime(): string {
  const seconds = Math.floor((performance.now() - scanStartedAt) / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function renderScanProgress(announce = false): void {
  if (!scanning) return;
  const update = scanProgress;
  const elapsed = elapsedScanTime();
  const phase = update?.phase ?? 'discovering';
  const labels: Record<InventoryScanProgress['phase'], string> = {
    discovering: 'Discovering plugin folders',
    metadata: 'Reading plugin metadata',
    icon: 'Reading plugin icon',
    size: 'Measuring bundle size',
    complete: 'Scan complete',
  };
  progressLabel.textContent = backgroundScan
    ? `Background update · ${labels[phase]}`
    : labels[phase];
  progressElapsed.textContent = `${elapsed} elapsed`;
  progressCount.textContent = !update
    ? 'Waiting for scanner…'
    : update.totalPlugins === null
      ? `${update.completedRoots} / ${update.totalRoots} folders checked`
      : `${update.completedPlugins} / ${update.totalPlugins} plugins read`;

  if (!update || update.totalPlugins === null) {
    progressBar.removeAttribute('value');
    progressBar.max = 1;
  } else {
    progressBar.max = Math.max(1, update.totalPlugins);
    progressBar.value =
      phase === 'complete' ? progressBar.max : update.completedPlugins;
  }
  progressBar.setAttribute(
    'aria-valuetext',
    `${labels[phase]} · ${progressCount.textContent}`,
  );

  const currentPath = update?.currentPath;
  progressDetail.textContent = currentPath
    ? `${update.currentFormat} · ${phase === 'discovering' ? currentPath : currentPath.split('/').pop()}`
    : phase === 'complete'
      ? 'Inventory ready. No files changed.'
      : 'Checking standard macOS locations. No files changed.';
  progressDetail.title = currentPath ?? '';

  // Keep the visual details current, but do not flood screen readers per plugin.
  if (announce)
    scanStatus.textContent = `${backgroundScan ? 'Background update · ' : ''}${labels[phase]} · ${progressCount.textContent} · ${elapsed}`;
}

function receiveScanProgress(progress: InventoryScanProgress): void {
  if (!scanning) return;
  scanProgress = progress;
  renderScanProgress();
}

function row(plugin: PluginInstallation, index: number): string {
  const name = escapeHtml(plugin.name);
  return `<tr class="plugin-row${plugin.id === selectedId ? ' selected' : ''}${selection.has(plugin.id) ? ' is-checked' : ''}">
    <td class="selection-cell"><input class="plugin-select" type="checkbox" data-select-index="${index}" aria-label="Select ${name} (${escapeHtml(plugin.format)})" ${selection.has(plugin.id) ? 'checked' : ''} ${!canSelectInventory() ? 'disabled' : ''} /></td>
    <td><button class="plugin-name" type="button" data-index="${index}" aria-label="Inspect ${name}" aria-expanded="${plugin.id === selectedId}" aria-controls="plugin-details">${pluginIcon(plugin)}<span class="plugin-label"><strong>${name}</strong><small>${escapeHtml(plugin.vendor ?? plugin.bundleIdentifier ?? 'Maker not available')}</small></span></button></td>
    <td><span class="format-tag">${escapeHtml(plugin.format)}</span></td>
    <td class="mono muted" title="${escapeHtml(plugin.version ?? 'Not available')}">${escapeHtml(plugin.version ?? '—')}</td>
    <td class="architecture">${plugin.architecture === 'Unknown' ? '<span class="unverified">Not identified</span>' : escapeHtml(plugin.architecture)}</td>
    <td class="added-cell muted" title="Bundle creation on this disk — indicative only">${escapeHtml(formatAddedDate(plugin.addedAt))}</td>
    <td class="size-cell mono">${formatBytes(plugin.apparentSizeBytes)}</td>
  </tr>`;
}

function showStatus(
  title: string,
  description: string,
  action: 'scan' | 'reset' | null,
  busy = false,
): void {
  statusPanel.hidden = false;
  element('#status-title').textContent = title;
  element('#status-description').textContent = description;
  element('#status-mark').innerHTML = icon(busy ? 'scan' : 'library');
  element('#status-mark').classList.toggle('is-scanning', busy);
  statusAction.hidden = !action;
  statusAction.dataset.action = action ?? '';
  statusAction.innerHTML = `${icon(action === 'reset' ? 'close' : 'scan')}<span>${action === 'reset' ? 'Clear filters' : 'Scan again'}</span>`;
  element('#scan-locations').hidden = true;
}

function closeDetails(restoreFocus = false): void {
  const previousId = selectedId;
  selectedId = null;
  detailsPanel.hidden = true;
  render();
  if (restoreFocus && inventory) {
    const index = filterInstallations(
      inventory.installations,
      filters,
    ).findIndex((plugin) => plugin.id === previousId);
    pluginList
      .querySelector<HTMLButtonElement>(`[data-index="${index}"]`)
      ?.focus();
  }
}

function showDetails(plugin: PluginInstallation, focus = true): void {
  selectedId = plugin.id;
  render();
  detailsPanel.hidden = false;
  const detail = (label: string, value: string) =>
    `<div><dt>${label}</dt><dd>${escapeHtml(value)}</dd></div>`;
  detailsPanel.innerHTML = `
    <div class="details-toolbar"><span class="section-label">Plugin details</span><button id="close-details" class="icon-button" type="button" aria-label="Close plugin details">${icon('close')}</button></div>
    <div class="details-heading"><div class="details-identity">${pluginIcon(plugin)}<span class="format-tag">${escapeHtml(plugin.format)}</span></div><h2 id="details-name">${escapeHtml(plugin.name)}</h2><p>${escapeHtml(plugin.vendor ?? 'Maker not available')}</p></div>
    <dl>${detail('Version', plugin.version ?? 'Not available')}${detail('Architecture', plugin.architecture === 'Unknown' ? 'Not identified' : plugin.architecture)}${detail('Date added (disk)', formatAddedDate(plugin.addedAt))}${detail('Location', plugin.scope)}${detail('Apparent size', formatBytes(plugin.apparentSizeBytes))}${detail('Signature', plugin.signed === null ? 'Not verified' : plugin.signed ? 'Signed' : 'Unsigned')}</dl>
    <div class="details-path"><h3 class="section-label">Bundle identifier</h3><code>${escapeHtml(plugin.bundleIdentifier ?? 'Not available')}</code><h3 class="section-label">Installed at</h3><code>${escapeHtml(plugin.path)}</code></div>
    <p class="details-note">Static bundle metadata only. Date added is the filesystem creation date; copying or replacing a bundle may change it. Compatibility and code signing are not validated by this scan.</p>
    <div class="details-actions"><button id="move-plugin-trash" class="danger-button file-action" type="button" ${scanning || trashView.busy || !canMoveInventory() ? 'disabled' : ''}>Move to internal Trash…</button><p>${inventory?.fromCache ? 'Saved inventory is read-only. Choose Rescan before moving plugins.' : 'Close your DAW first. Only this installation is moved; presets and licenses are not removed. You can restore it until Trash is emptied.'}</p></div>
  `;
  element<HTMLButtonElement>('#move-plugin-trash').addEventListener(
    'click',
    () => {
      if (canMoveInventory()) void trashView.move(plugin);
    },
  );
  element<HTMLButtonElement>('#close-details').addEventListener('click', () =>
    closeDetails(true),
  );
  if (focus) element<HTMLButtonElement>('#close-details').focus();
}

function render(): void {
  if (trashView.active) {
    trashView.render();
    return;
  }
  if (!inventory) return;
  const filtered = filterInstallations(inventory.installations, filters);
  // Filter changes discard hidden selections; sorting preserves them by ID.
  selection.retainVisible(filtered.map((plugin) => plugin.id));
  const hasFilters =
    Boolean(filters.search.trim()) ||
    filters.format !== 'all' ||
    filters.scope !== 'all' ||
    filters.dateAdded !== 'all';
  element('#date-range-error').hidden = !(
    filters.dateAdded === 'custom' &&
    addedFrom.value &&
    addedTo.value &&
    addedFrom.value > addedTo.value
  );

  for (const count of document.querySelectorAll<HTMLElement>('[data-count]')) {
    count.textContent = String(
      count.dataset.count === 'all'
        ? inventory.installations.length
        : inventory.installations.filter(
            (plugin) => plugin.format === count.dataset.count,
          ).length,
    );
  }
  const totalSize = inventory.installations.reduce(
    (total, plugin) => total + plugin.apparentSizeBytes,
    0,
  );
  element('#inventory-summary').textContent =
    `${inventory.installations.length} installation${inventory.installations.length === 1 ? '' : 's'} · ${formatBytes(totalSize)} apparent size`;
  element('#result-count').textContent = hasFilters
    ? `${filtered.length} of ${inventory.installations.length} installations`
    : `${filtered.length} installation${filtered.length === 1 ? '' : 's'}`;
  statusPanel.hidden = filtered.length > 0;
  tableSection.hidden = filtered.length === 0;
  pluginList.innerHTML = filtered.map(row).join('');
  updateSelectionControls();

  if (selectedId && !filtered.some((plugin) => plugin.id === selectedId)) {
    selectedId = null;
    detailsPanel.hidden = true;
  }
  if (filtered.length === 0) {
    showStatus(
      hasFilters ? 'No matching plugins.' : 'No plugins found.',
      hasFilters
        ? 'Try another name, format, location or date range.'
        : 'No supported bundles were found in the standard macOS plugin folders.',
      hasFilters ? 'reset' : 'scan',
    );
  }

  for (const heading of document.querySelectorAll<HTMLTableCellElement>(
    'th[data-column]',
  )) {
    if (heading.dataset.column === filters.sort)
      heading.setAttribute('aria-sort', filters.direction);
    else heading.removeAttribute('aria-sort');
  }

  element('#scan-warnings').hidden = inventory.warnings.length === 0;
  element('#warnings-summary').textContent =
    `${inventory.warnings.length} scan warning${inventory.warnings.length === 1 ? '' : 's'} — some locations could not be read`;
  element('#warnings-list').innerHTML = inventory.warnings
    .map((warning) => `<li>${escapeHtml(warning)}</li>`)
    .join('');
  if (!scanning && lastScan) {
    scanStatus.textContent = inventory.fromCache
      ? `Saved scan · ${lastScan.toLocaleString()} · Rescan before moving plugins`
      : `Scanned at ${lastScan.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · ${inventory.scannedRoots.length} folder${inventory.scannedRoots.length === 1 ? '' : 's'}${lastScanDuration ? ` · ${lastScanDuration}` : ''}`;
  }
}

async function restoreInventorySession(): Promise<void> {
  scanButton.disabled = true;
  scanStatus.textContent = 'Restoring saved inventory…';
  await restoreThenRefreshInventory({
    load: () =>
      window.pluginManager?.loadInventorySession?.() ?? Promise.resolve(null),
    restore: (saved) => {
      if (disposed) return;
      if (saved) {
        inventory = saved;
        // Never restore checked rows from an earlier application session.
        selection.clear();
        lastScan = saved.scannedAt ? new Date(saved.scannedAt) : null;
        scanButton.querySelector('span')!.textContent = 'Rescan';
      }
      loadingSession = false;
      scanButton.disabled = scanning || trashView.busy;
      if (!inventory) scanStatus.textContent = 'Read-only inventory';
      setFormat(filters.format);
      updateSelectionControls();
    },
    afterRestore: () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
    refresh: async () => {
      if (disposed || scanHasStarted || !window.pluginManager?.scanInventory)
        return;
      startupRefreshPending = true;
      await startStartupRefresh();
    },
  });
}

async function startStartupRefresh(): Promise<void> {
  if (
    disposed ||
    !startupRefreshPending ||
    scanHasStarted ||
    loadingSession ||
    trashView.busy
  )
    return;
  await scan(true);
}

async function scan(inBackground = false): Promise<void> {
  if (scanning || loadingSession || trashView.busy) return;
  scanHasStarted = true;
  startupRefreshPending = false;
  scanning = true;
  backgroundScan = inBackground;
  updateSelectionControls(!inBackground);
  for (const button of document.querySelectorAll<HTMLButtonElement>(
    '.file-action',
  ))
    button.disabled = true;
  trashView.render();
  scanStartedAt = performance.now();
  scanProgress = null;
  progressPanel.hidden = false;
  renderScanProgress(true);
  // Even when a large bundle takes time, elapsed time and the current phase
  // remain visible. Never advance the completed count on a timer.
  progressTimer = setInterval(() => renderScanProgress(true), 1000);
  scanButton.disabled = true;
  statusAction.disabled = true;
  scanButton.classList.add('is-scanning');
  scanButton.querySelector('span')!.textContent = inBackground
    ? 'Updating…'
    : 'Scanning…';
  element('.inventory-body').setAttribute('aria-busy', 'true');
  errorNotice.hidden = true;
  if (!inventory)
    showStatus(
      'Reading your plugin folders.',
      'Collecting static bundle metadata. Your files stay untouched.',
      null,
      true,
    );

  try {
    if (!window.pluginManager)
      throw new Error('Scanning is available in the desktop app.');
    inventory = await window.pluginManager.scanInventory(receiveScanProgress);
    if (inBackground)
      selection.retainVisible(
        inventory.installations.map((plugin) => plugin.id),
      );
    else selection.clear();
    lastScan = inventory.scannedAt ? new Date(inventory.scannedAt) : new Date();
    lastScanDuration = elapsedScanTime();
    const inspected =
      inBackground && selectedId
        ? visiblePlugins().find((plugin) => plugin.id === selectedId)
        : null;
    if (inspected) showDetails(inspected, false);
    else {
      selectedId = null;
      detailsPanel.hidden = true;
    }
    if (inventory.cacheWarning) {
      errorNotice.textContent = inventory.cacheWarning;
      errorNotice.hidden = false;
    }
  } catch (error) {
    errorNotice.textContent = `Scan failed. ${error instanceof Error ? error.message : 'Please try again.'}${inventory ? ' Your previous inventory is still shown.' : ''}`;
    errorNotice.hidden = false;
    if (!inventory)
      showStatus(
        'The scan could not finish.',
        'Check access to your plugin folders, then try again.',
        'scan',
      );
  } finally {
    clearInterval(progressTimer);
    progressTimer = undefined;
    progressPanel.hidden = true;
    scanning = false;
    backgroundScan = false;
    updateSelectionControls();
    for (const button of document.querySelectorAll<HTMLButtonElement>(
      '.file-action',
    ))
      button.disabled = false;
    trashView.render();
    scanButton.disabled = false;
    statusAction.disabled = false;
    scanButton.classList.remove('is-scanning');
    scanButton.querySelector('span')!.textContent = inventory
      ? 'Rescan'
      : 'Scan this Mac';
    element('.inventory-body').setAttribute('aria-busy', 'false');
    scanStatus.textContent = inventory ? '' : 'Read-only inventory';
    render();
  }
}

scanButton.addEventListener('click', () => void scan());
selectAll.addEventListener('change', () => {
  if (!canSelectInventory()) return;
  selection.selectVisible(
    visiblePlugins().map((plugin) => plugin.id),
    selectAll.checked,
  );
  updateSelectionControls();
});
clearSelection.addEventListener('click', () => {
  if (canSelectInventory()) {
    selection.clear();
    updateSelectionControls();
    selectAll.focus();
  }
});
trashSelected.addEventListener('click', async () => {
  if (scanning || trashView.busy || !canMoveInventory()) return;
  const plugins = visiblePlugins().filter((plugin) => selection.has(plugin.id));
  if (!plugins.length || plugins.length > 1000) return;
  await trashView.moveMany(plugins);
  updateSelectionControls();
  if (selection.size) trashSelected.focus();
  else element<HTMLButtonElement>('#trash-nav').focus();
});
pluginList.addEventListener('change', (event) => {
  const checkbox = event.target;
  if (
    !(checkbox instanceof HTMLInputElement) ||
    !checkbox.classList.contains('plugin-select') ||
    !canSelectInventory() ||
    trashView.busy
  )
    return;
  const plugin = visiblePlugins()[Number(checkbox.dataset.selectIndex)];
  if (plugin) selection.toggle(plugin.id, checkbox.checked);
  updateSelectionControls();
});
statusAction.addEventListener('click', () => {
  if (statusAction.dataset.action === 'reset') {
    searchInput.value = '';
    scopeFilter.value = 'all';
    dateFilter.value = 'all';
    addedFrom.value = '';
    addedTo.value = '';
    element('#date-range').hidden = true;
    filters.dateAdded = 'all';
    filters.addedFrom = '';
    filters.addedTo = '';
    filters.search = '';
    filters.scope = 'all';
    setFormat('all');
    searchInput.focus();
  } else void scan();
});

function setFormat(format: InventoryFilters['format']): void {
  if (!trashView.leave()) return;
  filters.format = format;
  saveViewPreferences();
  for (const button of document.querySelectorAll<HTMLButtonElement>(
    '[data-format]',
  )) {
    const active = button.dataset.format === format;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  }
  const label =
    formats.find(([value]) => value === format)?.[1] ??
    (format === 'all' ? 'All plugins' : format);
  element('#page-title').textContent = label;
  if (!inventory) {
    element('#inventory-summary').textContent =
      'Audio Units, VST, AAX and CLAP on this Mac';
    showStatus(
      'Your plugins will appear here',
      'Choose “Scan this Mac” to read the plugins in your audio folders. No plugins are loaded and no files are changed.',
      null,
    );
  }
  render();
}

document
  .querySelectorAll<HTMLButtonElement>('[data-format]')
  .forEach((button) => {
    button.addEventListener('click', () =>
      setFormat(button.dataset.format as InventoryFilters['format']),
    );
  });
searchInput.addEventListener('input', () => {
  filters.search = searchInput.value;
  saveViewPreferences();
  render();
});
scopeFilter.addEventListener('change', () => {
  filters.scope = scopeFilter.value as InventoryFilters['scope'];
  saveViewPreferences();
  render();
});
dateFilter.addEventListener('change', () => {
  filters.dateAdded = dateFilter.value as InventoryFilters['dateAdded'];
  element('#date-range').hidden = dateFilter.value !== 'custom';
  element('#date-range-error').hidden = true;
  saveViewPreferences();
  render();
});
for (const input of [addedFrom, addedTo])
  input.addEventListener('change', () => {
    filters.addedFrom = addedFrom.value;
    filters.addedTo = addedTo.value;
    saveViewPreferences();
    render();
  });
document
  .querySelectorAll<HTMLButtonElement>('[data-sort]')
  .forEach((button) => {
    button.addEventListener('click', () => {
      const column = button.dataset.sort as SortColumn;
      filters.direction =
        filters.sort === column && filters.direction === 'ascending'
          ? 'descending'
          : 'ascending';
      filters.sort = column;
      saveViewPreferences();
      render();
    });
  });
pluginList.addEventListener('click', (event) => {
  const button = (event.target as Element).closest<HTMLButtonElement>(
    '[data-index]',
  );
  const plugin =
    inventory && button
      ? filterInstallations(inventory.installations, filters)[
          Number(button.dataset.index)
        ]
      : null;
  if (plugin) showDetails(plugin);
});
document.addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
    event.preventDefault();
    searchInput.focus();
    searchInput.select();
  }
  if (event.key === 'Escape' && selectedId) closeDetails(true);
});

// Image errors do not bubble. A capture listener also covers rows and details
// created after a filter/sort, and the original format pictogram stays in place.
element('#app').addEventListener(
  'error',
  (event) => {
    const image = event.target;
    if (
      !(image instanceof HTMLImageElement) ||
      !image.classList.contains('plugin-artwork')
    )
      return;
    rejectPluginArtwork(image.src);
    for (const artwork of document.querySelectorAll<HTMLImageElement>(
      '.plugin-artwork',
    )) {
      if (artwork.src !== image.src) continue;
      const wrapper = artwork.parentElement!;
      artwork.remove();
      const remaining =
        wrapper.querySelector<HTMLImageElement>('.plugin-artwork');
      wrapper.classList.toggle('has-artwork', Boolean(remaining));
      wrapper.dataset.iconSource = remaining?.dataset.iconSource ?? 'format';
      wrapper.title = remaining?.dataset.iconLabel ?? 'Format pictogram';
    }
  },
  true,
);

void restoreInventorySession();

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    disposed = true;
    scanning = false;
    clearInterval(progressTimer);
    trashView.dispose();
  });
}
