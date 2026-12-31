// Forge passes paths relative to the application root, with a leading slash.
// Vite's default startsWith('/.vite') also admits sibling .vitest reports.
export function ignorePackagedFile(file) {
  return (
    file !== '' &&
    file !== '/package.json' &&
    file !== '/.vite' &&
    !/^\/\.vite\/(?:build|renderer)(?:\/|$)/.test(file)
  );
}
