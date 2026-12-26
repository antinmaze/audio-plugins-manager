import type { BrowserWindow } from 'electron';

export type LoadProblem = 'document' | 'renderer';

export function loadInterface(
  window: BrowserWindow,
  load: () => Promise<unknown>,
  report: (problem: LoadProblem, detail: string) => Promise<boolean>,
): void {
  let reporting = false;
  const failed = async (
    problem: LoadProblem,
    detail: string,
  ): Promise<void> => {
    if (window.isDestroyed() || reporting) return;
    reporting = true;
    try {
      const retry = await report(problem, detail);
      // Reload is explicit, never an automatic loop and never triggered by an
      // unrelated image/subframe failure. File operations are not replayed.
      if (retry && !window.isDestroyed()) attempt();
    } finally {
      reporting = false;
    }
  };
  const attempt = (): void => {
    void load().catch((error) =>
      failed(
        'document',
        error instanceof Error ? error.message : String(error),
      ),
    );
  };
  window.webContents.on('render-process-gone', (_event, details) => {
    void failed('renderer', details.reason);
  });
  attempt();
}
