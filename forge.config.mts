import type { ForgeConfig, StartOptions } from '@electron-forge/shared-types';
import { MakerZIP } from '@electron-forge/maker-zip';
import { MakerDMG } from '@electron-forge/maker-dmg';
import { VitePlugin } from '@electron-forge/plugin-vite';
import { FusesPlugin } from '@electron-forge/plugin-fuses';
import { FuseV1Options, FuseVersion } from '@electron/fuses';
import { prepareMacOSRuntime } from './scripts/prepare-macos-runtime.mjs';
import { ignorePackagedFile } from './scripts/package-files.mjs';

class AudioPluginsVitePlugin extends VitePlugin {
  async startLogic({ dir }: StartOptions): Promise<string> {
    // Keep Forge's normal spawn/restart handling with a branded native binary.
    return prepareMacOSRuntime(dir);
  }
}

const config: ForgeConfig = {
  packagerConfig: {
    appBundleId: 'com.example.audio-plugins-manager',
    extendInfo: {
      CFBundleName: 'AudioPlugins',
      CFBundleDisplayName: 'AudioPlugins',
    },
    asar: true,
    ignore: ignorePackagedFile,
    darwinDarkModeSupport: true,
    // This preview has no Developer ID certificate or notarization credentials.
    // Ad-hoc signing preserves bundle integrity but is not Apple trust approval.
    osxSign: {
      identity: '-',
      identityValidation: false,
      continueOnError: false,
      preAutoEntitlements: false,
      preEmbedProvisioningProfile: false,
      // Hardened Runtime library validation requires a real signing Team ID.
      // Do not claim Developer ID protections for this ad-hoc preview.
      optionsForFile: () => ({ hardenedRuntime: false, timestamp: 'none' }),
    },
  },
  rebuildConfig: {},
  makers: [new MakerDMG({ format: 'ULFO' }), new MakerZIP({}, ['darwin'])],
  plugins: [
    new AudioPluginsVitePlugin({
      build: [
        {
          entry: 'src/main.ts',
          config: 'vite.main.config.mts',
          target: 'main',
        },
        {
          entry: 'src/preload.ts',
          config: 'vite.preload.config.mts',
          target: 'preload',
        },
      ],
      renderer: [{ name: 'main_window', config: 'vite.renderer.config.mts' }],
    }),
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
    }),
  ],
};

export default config;
