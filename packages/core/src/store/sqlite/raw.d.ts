// Vite's import.meta.glob with `query: '?raw'` (each file's text), which electron-vite and Vitest both compile; the
// migrations use it so the SQL files ship inside the bundle. Declared here, and imported by the files that use it,
// so every program that compiles the core sees it (the same pattern as server/glob.d.ts).
export {};

declare global {
  interface ImportMeta {
    glob<T>(
      patterns: string | string[],
      options: { eager: true; query: '?raw'; import: 'default' },
    ): Record<string, T>;
  }
}
