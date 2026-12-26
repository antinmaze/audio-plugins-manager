import { describe, expect, it } from 'vitest';
import { PluginSelection } from '../src/renderer/plugin-selection';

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
