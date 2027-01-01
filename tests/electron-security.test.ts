import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  app: {
    isPackaged: true,
    requestSingleInstanceLock: vi.fn(),
    getPath: vi.fn(),
    getVersion: vi.fn(),
    setAboutPanelOptions: vi.fn(),
    on: vi.fn(),
    quit: vi.fn(),
    enableSandbox: vi.fn(),
    whenReady: vi.fn(),
  },
  BrowserWindow: Object.assign(vi.fn(), {
    fromWebContents: vi.fn(),
    getAllWindows: vi.fn(),
  }),
  window: {
    webContents: { setWindowOpenHandler: vi.fn(), on: vi.fn() },
    loadFile: vi.fn(),
    loadURL: vi.fn(),
  },
  mkdir: vi.fn(),
  protocol: { registerSchemesAsPrivileged: vi.fn(), handle: vi.fn() },
  session: {
    defaultSession: {
      setPermissionCheckHandler: vi.fn(),
      setPermissionRequestHandler: vi.fn(),
    },
  },
  loadInterface: vi.fn(),
  PluginTrash: vi.fn(),
}));

vi.mock('electron', () => ({
  app: mocks.app,
  BrowserWindow: mocks.BrowserWindow,
  dialog: { showMessageBox: vi.fn() },
  ipcMain: { handle: vi.fn() },
  protocol: mocks.protocol,
  session: mocks.session,
  Menu: { buildFromTemplate: vi.fn(), setApplicationMenu: vi.fn() },
}));
vi.mock('electron-squirrel-startup', () => ({ default: false }));
vi.mock('node:fs/promises', () => ({ default: { mkdir: mocks.mkdir } }));
vi.mock('../src/main/application-branding', () => ({
  configureApplicationIdentity: vi.fn(),
  createApplicationMenu: vi.fn(() => []),
}));
vi.mock('../src/main/trash/plugin-trash', () => ({
  PluginTrash: mocks.PluginTrash,
}));
vi.mock('../src/main/window-loading', () => ({
  loadInterface: mocks.loadInterface,
}));

describe('OWASP A02: Electron window security controls', () => {
  beforeEach(async () => {
    vi.resetModules();
    vi.resetAllMocks();
    vi.stubGlobal('MAIN_WINDOW_VITE_DEV_SERVER_URL', undefined);
    vi.stubGlobal('MAIN_WINDOW_VITE_NAME', 'main_window');
    mocks.app.requestSingleInstanceLock.mockReturnValue(true);
    mocks.app.getPath.mockReturnValue('/owasp-mocked-profile');
    mocks.app.getVersion.mockReturnValue('test');
    mocks.app.whenReady.mockResolvedValue(undefined);
    mocks.mkdir.mockResolvedValue(undefined);
    mocks.loadInterface.mockResolvedValue(undefined);
    mocks.BrowserWindow.mockImplementation(function () {
      return mocks.window;
    });
    mocks.PluginTrash.mockImplementation(function () {
      return {};
    });
    await import('../src/main');
    await vi.waitFor(() =>
      expect(mocks.BrowserWindow).toHaveBeenCalledTimes(1),
    );
  });

  afterEach(() => vi.unstubAllGlobals());

  it('enables the application sandbox before constructing the renderer', () => {
    expect(mocks.app.enableSandbox).toHaveBeenCalledExactlyOnceWith();
    expect(mocks.app.enableSandbox.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.BrowserWindow.mock.invocationCallOrder[0],
    );
  });

  it.runIf(process.platform === 'darwin')(
    'wires administrator fallback only from the build-time embedded worker',
    async () => {
      mocks.PluginTrash.mockClear();
      mocks.BrowserWindow.mockClear();
      vi.stubGlobal(
        'AUDIOPLUGINS_PRIVILEGED_HELPER_BASE64',
        Buffer.from('inert test worker bytes').toString('base64'),
      );
      vi.resetModules();
      await import('../src/main');
      await vi.waitFor(() =>
        expect(mocks.PluginTrash).toHaveBeenCalledTimes(1),
      );
      expect(mocks.PluginTrash.mock.calls[0][2]).toEqual(
        expect.objectContaining({ perform: expect.any(Function) }),
      );
    },
  );

  it('registers a standard secure protocol without CSP bypass or service workers', () => {
    expect(
      mocks.protocol.registerSchemesAsPrivileged,
    ).toHaveBeenCalledExactlyOnceWith([
      {
        scheme: 'audioplugins',
        privileges: {
          standard: true,
          secure: true,
          supportFetchAPI: true,
          corsEnabled: true,
        },
      },
    ]);
    expect(mocks.protocol.handle).toHaveBeenCalledExactlyOnceWith(
      'audioplugins',
      expect.any(Function),
    );
    expect(
      mocks.protocol.registerSchemesAsPrivileged.mock.invocationCallOrder[0],
    ).toBeLessThan(mocks.BrowserWindow.mock.invocationCallOrder[0]);
  });

  it('isolates and sandboxes the renderer without Node.js integration', () => {
    expect(mocks.BrowserWindow.mock.calls[0][0].webPreferences).toMatchObject({
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      preload: expect.stringMatching(/[/\\]preload\.cjs$/),
    });
    expect(
      path.isAbsolute(
        mocks.BrowserWindow.mock.calls[0][0].webPreferences.preload,
      ),
    ).toBe(true);
  });

  it.each([
    'allowRunningInsecureContent',
    'experimentalFeatures',
    'nodeIntegrationInWorker',
    'nodeIntegrationInSubFrames',
    'webviewTag',
  ])('does not enable the unsafe option %s', (option) => {
    expect(
      mocks.BrowserWindow.mock.calls[0][0].webPreferences[option],
    ).not.toBe(true);
  });

  it('does not opt into experimental Blink features', () => {
    expect(
      mocks.BrowserWindow.mock.calls[0][0].webPreferences.enableBlinkFeatures,
    ).toBeUndefined();
  });

  it('prevents webview attachment', () => {
    const handler = mocks.window.webContents.on.mock.calls.find(
      ([name]) => name === 'will-attach-webview',
    )![1];
    const event = { preventDefault: vi.fn() };
    handler(event);
    expect(event.preventDefault).toHaveBeenCalledExactlyOnceWith();
  });

  it.each(['about:blank', 'https://owasp.invalid/', 'file:///other.html'])(
    'denies a new window for %s',
    (url) => {
      const handler =
        mocks.window.webContents.setWindowOpenHandler.mock.calls[0][0];
      expect(handler({ url })).toEqual({ action: 'deny' });
    },
  );

  it.each([
    'https://owasp.invalid/',
    'http://localhost:5173/',
    'data:text/html,fixture',
    'javascript:void(0)',
    'about:blank',
    'file-not-a-scheme://fixture',
    'file:///tmp/other.html',
    'audioplugins://app/other.html',
  ])('prevents top-level navigation to %s', (url) => {
    const handler = mocks.window.webContents.on.mock.calls.find(
      ([name]) => name === 'will-navigate',
    )![1];
    const event = { preventDefault: vi.fn() };
    handler(event, url);
    expect(event.preventDefault).toHaveBeenCalledExactlyOnceWith();
  });

  it('loads the packaged renderer through its confined protocol', async () => {
    const load = mocks.loadInterface.mock.calls[0][1];
    await load();
    expect(mocks.window.loadFile).not.toHaveBeenCalled();
    expect(mocks.window.loadURL).toHaveBeenCalledExactlyOnceWith(
      'audioplugins://app/index.html',
    );
  });

  it('denies browser permission checks and requests before opening the window', () => {
    const session = mocks.session.defaultSession;
    expect(session.setPermissionCheckHandler).toHaveBeenCalledTimes(1);
    expect(session.setPermissionRequestHandler).toHaveBeenCalledTimes(1);
    expect(
      session.setPermissionCheckHandler.mock.invocationCallOrder[0],
    ).toBeLessThan(mocks.BrowserWindow.mock.invocationCallOrder[0]);
    const check = session.setPermissionCheckHandler.mock.calls[0][0];
    const request = session.setPermissionRequestHandler.mock.calls[0][0];
    for (const permission of [
      'media',
      'geolocation',
      'notifications',
      'unknown',
    ]) {
      expect(check(null, permission, 'audioplugins://app', {})).toBe(false);
      const callback = vi.fn();
      request(null, permission, callback, {});
      expect(callback).toHaveBeenCalledExactlyOnceWith(false);
    }
  });

  it.each(['will-frame-navigate', 'will-redirect'])(
    'blocks untrusted %s including subframes',
    (name) => {
      const listener = mocks.window.webContents.on.mock.calls.find(
        ([event]) => event === name,
      )?.[1];
      expect(listener).toBeTypeOf('function');
      for (const details of [
        { url: 'file:///tmp/other.html', isMainFrame: true },
        { url: 'audioplugins://app/index.html', isMainFrame: false },
      ]) {
        const event = { ...details, preventDefault: vi.fn() };
        listener(event);
        expect(event.preventDefault).toHaveBeenCalledExactlyOnceWith();
      }
    },
  );
});
