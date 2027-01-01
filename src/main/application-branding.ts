import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
} from 'node:fs';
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
  mkdirSync(userData, { recursive: true, mode: 0o700 });
  // Tighten only this verified user-owned profile directory, never its vault
  // contents, plugin payloads or system folders. Reject a substituted link.
  const descriptor = openSync(
    userData,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try {
    const original = fstatSync(descriptor);
    if (
      !original.isDirectory() ||
      (process.getuid && original.uid !== process.getuid())
    )
      throw new Error(
        'The application profile must be a user-owned directory.',
      );
    if ((original.mode & 0o7777) !== 0o700) fchmodSync(descriptor, 0o700);
    const current = lstatSync(userData),
      opened = fstatSync(descriptor);
    if (
      current.isSymbolicLink() ||
      current.dev !== original.dev ||
      current.ino !== original.ino ||
      (opened.mode & 0o7777) !== 0o700
    )
      throw new Error('The application profile changed during initialization.');
  } finally {
    closeSync(descriptor);
  }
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
