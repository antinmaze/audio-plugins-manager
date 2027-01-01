import { describe, expect, it } from 'vitest';
import {
  inventoryInteractionState,
  PluginSelection,
} from '../src/renderer/plugin-selection';

describe('selection is independent from filesystem authorization', () => {
  const idle = {
    hasInventory: true,
    fromCache: true,
    loadingSession: false,
    scanning: false,
    busy: false,
  };

  it('lets a reopened saved inventory be selected without authorizing moves', () => {
    expect(inventoryInteractionState(idle)).toEqual({
      canSelect: true,
      canMove: false,
    });
    const selection = new PluginSelection();
    if (inventoryInteractionState(idle).canSelect)
      selection.selectVisible(['VST3:one', 'VST3:two'], true);
    expect(selection.values()).toEqual(['VST3:one', 'VST3:two']);
    selection.toggle('VST3:one', false);
    expect(selection.state(['VST3:one', 'VST3:two'])).toEqual({
      checked: false,
      indeterminate: true,
    });
  });

  it('allows both selection and moves after a fresh scan', () => {
    expect(inventoryInteractionState({ ...idle, fromCache: false })).toEqual({
      canSelect: true,
      canMove: true,
    });
  });

  it('keeps selection available during background refresh but never permits moves while scanning', () => {
    expect(
      inventoryInteractionState({
        ...idle,
        scanning: true,
        backgroundScan: true,
      }),
    ).toEqual({ canSelect: true, canMove: false });
    expect(
      inventoryInteractionState({
        ...idle,
        fromCache: false,
        scanning: true,
        backgroundScan: true,
      }),
    ).toEqual({ canSelect: true, canMove: false });
    expect(
      inventoryInteractionState({
        ...idle,
        busy: true,
        scanning: true,
        backgroundScan: true,
      }),
    ).toEqual({ canSelect: false, canMove: false });
  });

  it('retains only still-visible existing IDs when fresh background results arrive', () => {
    const selection = new PluginSelection();
    selection.selectVisible(['VST3:kept', 'VST3:removed'], true);
    selection.retainVisible(['VST3:kept', 'VST3:new']);
    expect(selection.values()).toEqual(['VST3:kept']);
  });

  it.each(['loadingSession', 'scanning', 'busy'] as const)(
    'disables interaction while %s',
    (flag) => {
      expect(inventoryInteractionState({ ...idle, [flag]: true })).toEqual({
        canSelect: false,
        canMove: false,
      });
    },
  );

  it('does not allow selection without an inventory', () => {
    expect(inventoryInteractionState({ ...idle, hasInventory: false })).toEqual(
      { canSelect: false, canMove: false },
    );
  });
});

describe('plugin multi-selection', () => {
  it('toggles stable IDs without duplicates', () => {
    const selection = new PluginSelection();
    selection.toggle('AU:one', true);
    selection.toggle('AU:one', true);
    expect(selection.size).toBe(1);
    expect(selection.has('AU:one')).toBe(true);
    selection.toggle('AU:one', false);
    expect(selection.size).toBe(0);
  });

  it('selects only visible IDs and exposes mixed header state', () => {
    const selection = new PluginSelection();
    expect(selection.state([])).toEqual({
      checked: false,
      indeterminate: false,
    });
    selection.selectVisible(['AU:a', 'AU:b'], true);
    expect(selection.values()).toEqual(['AU:a', 'AU:b']);
    expect(selection.state(['AU:a', 'AU:b'])).toEqual({
      checked: true,
      indeterminate: false,
    });
    selection.remove('AU:a');
    expect(selection.state(['AU:a', 'AU:b'])).toEqual({
      checked: false,
      indeterminate: true,
    });
    selection.selectVisible(['AU:b'], false);
    expect(selection.size).toBe(0);
  });

  it('discards hidden selections on filtering, never targeting hidden results', () => {
    const selection = new PluginSelection();
    selection.selectVisible(['a', 'b', 'c'], true);
    selection.retainVisible(['b']);
    expect(selection.values()).toEqual(['b']);
    selection.retainVisible(['a', 'b', 'c']);
    expect(selection.values()).toEqual(['b']);
    selection.retainVisible([]);
    expect(selection.size).toBe(0);
  });

  it('preserves selected identities through sorting and removes only successes', () => {
    const selection = new PluginSelection();
    selection.selectVisible(['a', 'b', 'c'], true);
    selection.retainVisible(['c', 'b', 'a']);
    expect(selection.size).toBe(3);
    selection.remove('a');
    selection.remove('c');
    expect(selection.values()).toEqual(['b']);
    selection.clear();
    expect(selection.size).toBe(0);
  });
});
