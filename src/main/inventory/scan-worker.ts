import { Worker } from 'node:worker_threads';
import type { PluginInstallation } from '../../shared/plugin';
import type { RootScanOptions, RootScanProgress } from './scan-root';
import type { ScanRoot } from './scanner';

export interface ScanWorkerData {
  root: ScanRoot;
  pluginPaths: readonly string[];
  readIcons: boolean;
}

export type ScanWorkerMessage =
  | { type: 'progress'; progress: RootScanProgress }
  | {
      type: 'icon';
      requestId: number;
      pluginPath: string;
      iconFile: string | null;
    }
  | { type: 'result'; installations: PluginInstallation[] }
  | { type: 'error'; message: string };

export interface ScanWorkerIconReply {
  type: 'icon-result';
  requestId: number;
  iconDataUrl: string | null;
}

export async function scanRootInWorker(
  workerPath: string,
  { root, pluginPaths, onProgress, readIcon, signal }: RootScanOptions,
): Promise<PluginInstallation[]> {
  signal?.throwIfAborted();
  const worker = new Worker(workerPath, {
    workerData: {
      root,
      pluginPaths,
      readIcons: Boolean(readIcon),
    } satisfies ScanWorkerData,
    execArgv: [],
  });
  const allowedPaths = new Set(pluginPaths);
  let settled = false;
  let abort: (() => void) | undefined;
  try {
    return await new Promise<PluginInstallation[]>((resolve, reject) => {
      const fail = (error: unknown): void => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      abort = () => fail(signal?.reason ?? new Error('Inventory scan aborted'));
      signal?.addEventListener('abort', abort, { once: true });
      worker.once('error', fail);
      worker.once('exit', (code) =>
        fail(
          new Error(
            `Inventory worker exited before returning results (code ${code})`,
          ),
        ),
      );
      worker.on('message', (message: ScanWorkerMessage) => {
        if (settled) return;
        try {
          switch (message.type) {
            case 'progress':
              onProgress?.(message.progress);
              break;
            case 'icon':
              if (!allowedPaths.has(message.pluginPath))
                throw new Error(
                  'Inventory worker requested artwork outside its directory',
                );
              // At most one pending icon per active directory, never in a worker.
              void Promise.resolve()
                .then(
                  () =>
                    readIcon?.(message.pluginPath, message.iconFile) ?? null,
                )
                .catch(() => null)
                .then((iconDataUrl) => {
                  if (!settled)
                    worker.postMessage({
                      type: 'icon-result',
                      requestId: message.requestId,
                      iconDataUrl,
                    } satisfies ScanWorkerIconReply);
                })
                .catch(fail);
              break;
            case 'result':
              settled = true;
              resolve(message.installations);
              break;
            case 'error':
              fail(new Error(message.message));
              break;
            default:
              fail(new Error('Invalid inventory worker message'));
          }
        } catch (error) {
          fail(error);
        }
      });
    });
  } finally {
    if (abort) signal?.removeEventListener('abort', abort);
    // Completion, crashes and cancellation all wait for actual thread shutdown.
    await worker.terminate();
    worker.removeAllListeners();
  }
}
