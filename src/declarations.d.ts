/// <reference types="@electron-forge/plugin-vite/forge-vite-env" />
/// <reference types="vite/client" />
declare module '*.css';

import type { PluginManagerAPI } from './shared/plugin';

declare global {
  interface Window {
    pluginManager: PluginManagerAPI;
  }
}

export {};
