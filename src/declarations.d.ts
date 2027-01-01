/// <reference types="@electron-forge/plugin-vite/forge-vite-env" />
/// <reference types="vite/client" />
declare module '*.css';

import type { PluginManagerAPI } from './shared/plugin';

declare global {
  const AUDIOPLUGINS_PRIVILEGED_HELPER_BASE64: string;
  interface Window {
    pluginManager: PluginManagerAPI;
  }
}

export {};
