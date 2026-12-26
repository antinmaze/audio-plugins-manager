import { afterEach, describe, expect, it, vi } from 'vitest';
import { startRenderer } from '../src/renderer/startup';

const feedback = () => ({ ready: vi.fn(), delayed: vi.fn(), failed: vi.fn() });

describe('initial interface loading', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('marks a completed import ready and removes the initial timeout', async () => {
    vi.useFakeTimers();
    const view = feedback();
    await startRenderer(async () => {}, view);
    await vi.runAllTimersAsync();
    expect(view.ready).toHaveBeenCalledOnce();
    expect(view.delayed).not.toHaveBeenCalled();
    expect(view.failed).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['sync', 'async'])(
    'turns an %s import failure into explicit feedback',
    async (mode) => {
      vi.useFakeTimers();
      const view = feedback();
      const error = new Error('Missing renderer module');
      await startRenderer(
        mode === 'sync'
          ? () => {
              throw error;
            }
          : () => Promise.reject(error),
        view,
      );
      expect(view.failed).toHaveBeenCalledExactlyOnceWith(error);
      expect(view.ready).not.toHaveBeenCalled();
      await vi.runAllTimersAsync();
      expect(view.delayed).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('explains a slow startup without aborting or faking success', async () => {
    vi.useFakeTimers();
    let finish!: () => void;
    const view = feedback();
    const loading = startRenderer(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
      view,
    );
    await vi.advanceTimersByTimeAsync(15000);
    expect(view.delayed).toHaveBeenCalledOnce();
    expect(view.ready).not.toHaveBeenCalled();
    expect(view.failed).not.toHaveBeenCalled();
    finish();
    await loading;
    expect(view.ready).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});
