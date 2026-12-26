import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { App, MenuItemConstructorOptions } from 'electron';
import { APPLICATION_NAME } from '../shared/application-name';

export function configureApplicationIdentity(
  application: Pick<App, 'getPath' | 'setPath' | 'setName'>,
): void {
  // Keep the original vault/profile location across product-name changes.
  // Configure it before the single-instance lock and Chromium sessions start.
  const userData = path.join(
    application.getPath('appData'),
    'Audio Plugin Manager',
  );
  mkdirSync(userData, { recursive: true });
  application.setPath('userData', userData);
  application.setName(APPLICATION_NAME);
}

export function createApplicationMenu(
  platform: NodeJS.Platform,
): MenuItemConstructorOptions[] {
  const menu: MenuItemConstructorOptions[] = [];
  if (platform === 'darwin') {
    menu.push({
      label: 'AudioPlugins',
      submenu: [
        { role: 'about', label: `About ${APPLICATION_NAME}` },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide', label: 'Hide AudioPlugins' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit', label: 'Quit AudioPlugins' },
      ],
    });
  }
  menu.push(
    { role: 'fileMenu' },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  );
  return menu;
}
