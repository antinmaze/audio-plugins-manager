import { defineConfig } from 'vite';

// Bundle the Node-only worker beside main in both Forge dev and packaged builds.
export default defineConfig({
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
});
