import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  configureApplicationIdentity,
  createApplicationMenu,
} from '../src/main/application-branding';

describe('application branding', () => {
  let directory: string;
  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'app-branding-test-'));
  });
  afterEach(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });

  it('renames the application without abandoning the existing internal Trash', async () => {
    const oldProfile = path.join(directory, 'Audio Plugin Manager');
    const vault = path.join(oldProfile, 'PluginTrash');
    await fs.mkdir(vault, { recursive: true });
    await fs.writeFile(path.join(vault, 'sentinel'), 'preserved');
    let name = 'Electron';
    let userData = path.join(directory, 'AudioPlugins Manager');
    configureApplicationIdentity({
      getPath: (key) => (key === 'appData' ? directory : userData),
      setName: (value) => {
        name = value;
      },
      setPath: (key, value) => {
        if (key === 'userData') userData = value;
      },
    });
    expect(name).toBe('AudioPlugins Manager');
    expect(userData).toBe(oldProfile);
    expect(
      await fs.readFile(path.join(userData, 'PluginTrash', 'sentinel'), 'utf8'),
    ).toBe('preserved');
  });

  it('creates the stable profile on first launch before setting its path', async () => {
    let userData = '';
    configureApplicationIdentity({
      getPath: () => directory,
      setName: () => {},
      setPath: (_key, value) => {
        userData = value;
      },
    });
    expect((await fs.stat(userData)).isDirectory()).toBe(true);
    expect((await fs.stat(userData)).mode & 0o777).toBe(0o700);
    expect(userData).toBe(path.join(directory, 'Audio Plugin Manager'));
  });

  it('privatizes a verified existing profile without changing its vault or payload permissions', async () => {
    const profile = path.join(directory, 'Audio Plugin Manager');
    const payload = path.join(profile, 'PluginTrash', 'payload');
    await fs.mkdir(payload, { recursive: true });
    await fs.chmod(profile, 0o755);
    await fs.chmod(payload, 0o755);
    await fs.writeFile(path.join(payload, 'sentinel'), 'preserved');
    configureApplicationIdentity({
      getPath: () => directory,
      setName: () => {},
      setPath: () => {},
    });
    expect((await fs.lstat(profile)).mode & 0o777).toBe(0o700);
    expect((await fs.lstat(payload)).mode & 0o777).toBe(0o755);
    expect(await fs.readFile(path.join(payload, 'sentinel'), 'utf8')).toBe(
      'preserved',
    );
  });

  it('rejects a symlinked legacy profile without changing its target', async () => {
    const outside = path.join(directory, 'outside');
    await fs.mkdir(outside, { mode: 0o755 });
    await fs.chmod(outside, 0o755);
    await fs.symlink(outside, path.join(directory, 'Audio Plugin Manager'));
    expect(() =>
      configureApplicationIdentity({
        getPath: () => directory,
        setName: () => {},
        setPath: () => {},
      }),
    ).toThrow();
    expect((await fs.stat(outside)).mode & 0o777).toBe(0o755);
  });

  it('uses AudioPlugins in the macOS application menu and keeps native actions', () => {
    const menu = createApplicationMenu('darwin');
    expect(menu[0].label).toBe('AudioPlugins');
    const submenu = menu[0].submenu as Electron.MenuItemConstructorOptions[];
    expect(submenu.find((item) => item.role === 'about')?.label).toBe(
      'About AudioPlugins Manager',
    );
    expect(submenu.find((item) => item.role === 'hide')?.label).toBe(
      'Hide AudioPlugins',
    );
    expect(submenu.find((item) => item.role === 'quit')?.label).toBe(
      'Quit AudioPlugins',
    );
    expect(submenu.some((item) => item.role === 'services')).toBe(true);
    expect(menu.map((item) => item.role)).toEqual([
      undefined,
      'fileMenu',
      'editMenu',
      'viewMenu',
      'windowMenu',
    ]);
  });

  it('keeps standard menus without a macOS application menu on other platforms', () => {
    expect(createApplicationMenu('linux').map((item) => item.role)).toEqual([
      'fileMenu',
      'editMenu',
      'viewMenu',
      'windowMenu',
    ]);
  });
});
