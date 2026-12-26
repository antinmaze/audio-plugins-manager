import { parentPort, workerData } from 'node:worker_threads';
import { scanRootPlugins } from './scan-root';
import type {
  ScanWorkerData,
  ScanWorkerIconReply,
  ScanWorkerMessage,
} from './scan-worker';

const port = parentPort;
if (!port) throw new Error('Inventory scanner must run in a worker thread');
const { root, pluginPaths, readIcons } = workerData as ScanWorkerData;
let nextRequestId = 0;
const pendingIcons = new Map<number, (icon: string | null) => void>();
const send = (message: ScanWorkerMessage): void => port.postMessage(message);

port.on('message', (reply: ScanWorkerIconReply) => {
  if (reply.type !== 'icon-result') return;
  const resolve = pendingIcons.get(reply.requestId);
  pendingIcons.delete(reply.requestId);
  resolve?.(reply.iconDataUrl);
});

void scanRootPlugins({
  root,
  pluginPaths,
  onProgress: (progress) => send({ type: 'progress', progress }),
  // Electron nativeImage stays on the main thread. No Electron import here.
  readIcon: readIcons
    ? (pluginPath, iconFile) =>
        new Promise((resolve) => {
          const requestId = ++nextRequestId;
          pendingIcons.set(requestId, resolve);
          send({ type: 'icon', requestId, pluginPath, iconFile });
        })
    : undefined,
}).then(
  (installations) => send({ type: 'result', installations }),
  (error: unknown) =>
    send({
      type: 'error',
      message:
        error instanceof Error ? error.message : 'Inventory worker failed',
    }),
);
