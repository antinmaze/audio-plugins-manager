import { EventEmitter } from 'node:events';
import type { BrowserWindow } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { loadInterface } from '../src/main/window-loading';

function fixture() {
  const contents = new EventEmitter();
  const window = { isDestroyed: vi.fn(() => false), webContents: contents };
  return { window, contents, native: window as unknown as BrowserWindow };
}
const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

describe('Electron window loading', () => {
  it('loads the initial URL without recovery prompts on success', async () => {
    const view = fixture();
    const load = vi.fn().mockResolvedValue(undefined);
    const report = vi.fn();
    loadInterface(view.native, load, report);
    await settle();
    expect(load).toHaveBeenCalledOnce();
    expect(report).not.toHaveBeenCalled();
  });

  it('surfaces document failure and reloads only when explicitly requested', async () => {
    const view = fixture();
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error('ERR_CONNECTION_REFUSED'))
      .mockResolvedValue(undefined);
    const report = vi.fn().mockResolvedValue(true);
    loadInterface(view.native, load, report);
    await settle();
    expect(report).toHaveBeenCalledExactlyOnceWith(
      'document',
      'ERR_CONNECTION_REFUSED',
    );
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('does not silently retry or replay any file operations on cancellation', async () => {
    const view = fixture();
    const load = vi.fn().mockRejectedValue(new Error('Unavailable'));
    const report = vi.fn().mockResolvedValue(false);
    loadInterface(view.native, load, report);
    await settle();
    expect(report).toHaveBeenCalledOnce();
    expect(load).toHaveBeenCalledOnce();
  });

  it('reports a renderer crash but ignores unrelated subresource load failures', async () => {
    const view = fixture();
    const load = vi.fn().mockResolvedValue(undefined);
    const report = vi.fn().mockResolvedValue(false);
    loadInterface(view.native, load, report);
    view.contents.emit(
      'did-fail-load',
      {},
      -3,
      'image missing',
      'data:image/png',
      false,
    );
    expect(report).not.toHaveBeenCalled();
    view.contents.emit('render-process-gone', {}, { reason: 'crashed' });
    await settle();
    expect(report).toHaveBeenCalledExactlyOnceWith('renderer', 'crashed');
    expect(load).toHaveBeenCalledOnce();
  });

  it('does not stack prompts or reload a closed window', async () => {
    const view = fixture();
    const load = vi.fn().mockResolvedValue(undefined);
    let resolve!: (retry: boolean) => void;
    const report = vi.fn(
      () =>
        new Promise<boolean>((finish) => {
          resolve = finish;
        }),
    );
    loadInterface(view.native, load, report);
    view.contents.emit('render-process-gone', {}, { reason: 'crashed' });
    view.contents.emit('render-process-gone', {}, { reason: 'crashed' });
    expect(report).toHaveBeenCalledOnce();
    view.window.isDestroyed.mockReturnValue(true);
    resolve(true);
    await settle();
    expect(load).toHaveBeenCalledOnce();
  });
});
