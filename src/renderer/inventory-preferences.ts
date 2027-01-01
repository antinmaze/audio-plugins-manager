import type { InventoryFilters } from './inventory-view';

const storageKey = 'audioplugins.inventory-view.v1';
// Even 512 JSON-escaped search characters fit comfortably within this bound.
const maxStoredCharacters = 8192;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOneOf<T extends string>(
  value: unknown,
  choices: readonly T[],
): value is T {
  return (
    typeof value === 'string' && choices.some((choice) => choice === value)
  );
}

function isCalendarDate(value: unknown): value is string | undefined {
  if (value === undefined || value === '') return true;
  if (
    typeof value !== 'string' ||
    value.length !== 10 ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value)
  ) {
    return false;
  }

  const [year, month, day] = value.split('-').map(Number);
  if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1) {
    return false;
  }
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [
    31,
    leapYear ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];
  return day <= daysInMonth[month - 1];
}

function validatedFilters(value: unknown): InventoryFilters | null {
  if (!isRecord(value)) return null;
  const {
    search,
    format,
    scope,
    sort,
    direction,
    dateAdded,
    addedFrom,
    addedTo,
  } = value;

  if (
    typeof search !== 'string' ||
    search.length > 512 ||
    !isOneOf(format, ['all', 'AU', 'VST2', 'VST3', 'AAX', 'CLAP']) ||
    !isOneOf(scope, ['all', 'System', 'User']) ||
    !isOneOf(sort, [
      'name',
      'format',
      'version',
      'architecture',
      'apparentSizeBytes',
      'addedAt',
    ]) ||
    !isOneOf(direction, ['ascending', 'descending']) ||
    (dateAdded !== undefined &&
      !isOneOf(dateAdded, [
        'all',
        '7',
        '30',
        '90',
        '365',
        'custom',
        'unknown',
      ])) ||
    !isCalendarDate(addedFrom) ||
    !isCalendarDate(addedTo) ||
    (addedFrom && addedTo && addedFrom > addedTo)
  ) {
    return null;
  }

  // Never spread persisted input: selections, inspected plugins and inventory
  // must not cross this boundary, even when supplied alongside valid filters.
  return {
    search,
    format,
    scope,
    sort,
    direction,
    ...(dateAdded === undefined ? {} : { dateAdded }),
    ...(addedFrom === undefined ? {} : { addedFrom }),
    ...(addedTo === undefined ? {} : { addedTo }),
  };
}

export function loadInventoryPreferences(
  storage: Pick<Storage, 'getItem'>,
): InventoryFilters | null {
  try {
    const raw = storage.getItem(storageKey);
    if (typeof raw !== 'string' || raw.length > maxStoredCharacters)
      return null;
    const saved: unknown = JSON.parse(raw);
    if (!isRecord(saved) || saved.version !== 1) return null;
    return validatedFilters(saved.filters);
  } catch {
    // Missing, corrupt or inaccessible preferences must never block startup.
    return null;
  }
}

export function saveInventoryPreferences(
  storage: Pick<Storage, 'setItem'>,
  filters: InventoryFilters,
): void {
  try {
    const validated = validatedFilters(filters);
    if (!validated) return;
    storage.setItem(
      storageKey,
      JSON.stringify({ version: 1, filters: validated }),
    );
  } catch {
    // Persistence is best-effort, including when storage is full or disabled.
  }
}
