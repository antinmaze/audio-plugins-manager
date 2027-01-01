import { defineConfig, type UserConfig } from 'vite';
import { buildPrivilegedHelper } from './scripts/build-privileged-helper.mjs';

// Bundle the Node-only worker beside main in both Forge dev and packaged builds.
export default defineConfig(async (): Promise<UserConfig> => {
  const helper =
    process.platform === 'darwin'
      ? await buildPrivilegedHelper({ arch: 'universal' })
      : { base64: '' };
  return {
    define: {
      AUDIOPLUGINS_PRIVILEGED_HELPER_BASE64: JSON.stringify(helper.base64),
    },
    build: {
      lib: {
        entry: {
          main: 'src/main.ts',
          'inventory-worker': 'src/main/inventory/inventory-worker.ts',
        },
        formats: ['cjs'],
        fileName: (_format, entryName) => `${entryName}.cjs`,
      },
      rollupOptions: { output: { chunkFileNames: '[name]-[hash].cjs' } },
    },
  };
});
