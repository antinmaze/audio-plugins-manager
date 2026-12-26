import type {
  PluginFormat,
  PluginInstallation,
  PluginScope,
} from '../shared/plugin';

export type SortColumn =
  | 'name'
  | 'format'
  | 'version'
  | 'architecture'
  | 'apparentSizeBytes'
  | 'addedAt';

export interface InventoryFilters {
  search: string;
  format: PluginFormat | 'all';
  scope: PluginScope | 'all';
  sort: SortColumn;
  direction: 'ascending' | 'descending';
  dateAdded?: 'all' | '7' | '30' | '90' | '365' | 'unknown' | 'custom';
  addedFrom?: string;
  addedTo?: string;
}

function addedTimestamp(value?: string | null): number | null {
  if (!value) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function localDate(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(0);
  date.setHours(0, 0, 0, 0);
  // setFullYear avoids the Date constructor's special handling of 00–99.
  date.setFullYear(year, month - 1, day);
  return date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day
    ? date
    : null;
}

export function filterInstallations(
  installations: PluginInstallation[],
  filters: InventoryFilters,
  now: Date = new Date(),
): PluginInstallation[] {
  const search = filters.search.trim().toLocaleLowerCase();
  const dateAdded = filters.dateAdded ?? 'all';
  let addedFrom = -Infinity;
  let addedBefore = Infinity;
  if (dateAdded === 'custom') {
    if (filters.addedFrom) {
      const date = localDate(filters.addedFrom);
      if (!date) return [];
      addedFrom = date.getTime();
    }
    if (filters.addedTo) {
      const date = localDate(filters.addedTo);
      if (!date) return [];
      // Advance the local calendar day, which is not always 24 hours at DST.
      date.setDate(date.getDate() + 1);
      date.setHours(0, 0, 0, 0);
      addedBefore = date.getTime();
    }
    if (addedFrom >= addedBefore) return [];
  } else if (dateAdded !== 'all' && dateAdded !== 'unknown') {
    if (!Number.isFinite(now.getTime())) return [];
    const date = new Date(now);
    date.setDate(date.getDate() - (Number(dateAdded) - 1));
    date.setHours(0, 0, 0, 0);
    addedFrom = date.getTime();
    // Timestamps have millisecond precision; include now but nothing later.
    addedBefore = now.getTime() + 1;
  }
  return installations
    .filter((plugin) => {
      const matchesSearch =
        !search ||
        [plugin.name, plugin.vendor, plugin.bundleIdentifier, plugin.path].some(
          (value) => value?.toLocaleLowerCase().includes(search),
        );
      const addedAt = addedTimestamp(plugin.addedAt);
      const matchesAddedDate =
        dateAdded === 'all' ||
        (dateAdded === 'custom' && !filters.addedFrom && !filters.addedTo) ||
        (dateAdded === 'unknown'
          ? addedAt === null
          : addedAt !== null && addedAt >= addedFrom && addedAt < addedBefore);
      return (
        matchesSearch &&
        (filters.format === 'all' || plugin.format === filters.format) &&
        (filters.scope === 'all' || plugin.scope === filters.scope) &&
        matchesAddedDate
      );
    })
    .sort((a, b) => {
      let order: number;
      if (filters.sort === 'addedAt') {
        const first = addedTimestamp(a.addedAt);
        const second = addedTimestamp(b.addedAt);
        // Unknown dates stay last regardless of the requested direction.
        if (first === null && second !== null) return 1;
        if (first !== null && second === null) return -1;
        order = first === null || second === null ? 0 : first - second;
      } else {
        const first = a[filters.sort] ?? '';
        const second = b[filters.sort] ?? '';
        order =
          typeof first === 'number' && typeof second === 'number'
            ? first - second
            : String(first).localeCompare(String(second), undefined, {
                numeric: true,
                sensitivity: 'base',
              });
      }
      return (
        (filters.direction === 'ascending' ? order : -order) ||
        a.name.localeCompare(b.name) ||
        a.path.localeCompare(b.path)
      );
    });
}

export function formatAddedDate(value?: string | null): string {
  const timestamp = addedTimestamp(value);
  if (timestamp === null) return 'Not available';
  return new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  }).format(timestamp);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

// Metadata is untrusted, including when it appears inside an HTML attribute.
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    };
    return entities[character];
  });
}
