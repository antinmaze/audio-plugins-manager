import { startRenderer } from './renderer/startup';

const startup = document.querySelector<HTMLElement>('#startup')!;
const title = document.querySelector<HTMLElement>('#startup-title')!;
const message = document.querySelector<HTMLElement>('#startup-message')!;
const detail = document.querySelector<HTMLElement>('#startup-detail')!;
const reload = document.querySelector<HTMLButtonElement>('#startup-reload')!;
reload.disabled = false;
reload.addEventListener('click', () => location.reload());

void startRenderer(
  async () => {
    // A dynamic boundary catches missing modules, asset imports and synchronous
    // renderer initialization errors instead of leaving an empty #app.
    await import('./renderer');
    if (!document.querySelector('#app .content'))
      throw new Error('The interface did not initialize.');
  },
  {
    ready: () => {
      startup.hidden = true;
    },
    delayed: () => {
      title.textContent = 'The interface is taking longer to load.';
      message.textContent =
        'Still waiting for the interface. You can reload it or close and reopen the app.';
      reload.hidden = false;
    },
    failed: (error) => {
      console.error('Interface startup failed:', error);
      title.textContent = 'The interface could not load.';
      message.textContent =
        'Reload the interface. If the problem persists, close and reopen the desktop app. No plugin operation was started.';
      detail.textContent =
        error instanceof Error ? error.message : 'Unexpected startup error';
      detail.hidden = false;
      startup.setAttribute('role', 'alert');
      reload.hidden = false;
    },
  },
);
