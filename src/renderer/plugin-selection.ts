// Checking a row is local UI state, not permission to mutate a cached path.
export function inventoryInteractionState(state: {
  hasInventory: boolean;
  fromCache: boolean;
  loadingSession: boolean;
  scanning: boolean;
  backgroundScan?: boolean;
  busy: boolean;
}): { canSelect: boolean; canMove: boolean } {
  const canSelect =
    state.hasInventory &&
    !state.loadingSession &&
    (!state.scanning || state.backgroundScan === true) &&
    !state.busy;
  return {
    canSelect,
    canMove: canSelect && !state.fromCache && !state.scanning,
  };
}

export class PluginSelection {
  private ids = new Set<string>();

  get size(): number {
    return this.ids.size;
  }
  has(id: string): boolean {
    return this.ids.has(id);
  }
  values(): string[] {
    return [...this.ids];
  }
  clear(): void {
    this.ids.clear();
  }
  remove(id: string): void {
    this.ids.delete(id);
  }

  toggle(id: string, selected: boolean): void {
    if (selected) this.ids.add(id);
    else this.ids.delete(id);
  }

  selectVisible(ids: string[], selected: boolean): void {
    for (const id of ids) this.toggle(id, selected);
  }

  retainVisible(ids: string[]): void {
    const visible = new Set(ids);
    for (const id of this.ids) if (!visible.has(id)) this.ids.delete(id);
  }

  state(ids: string[]): { checked: boolean; indeterminate: boolean } {
    const count = ids.filter((id) => this.ids.has(id)).length;
    return {
      checked: ids.length > 0 && count === ids.length,
      indeterminate: count > 0 && count < ids.length,
    };
  }
}
