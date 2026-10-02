// Vite's import.meta.glob (spec 01 §3.2), which electron-vite and Vitest both compile. Declared here rather than
// through vite/client, and imported by the files that use it, so every program that compiles the core sees it.
export {};

declare global {
  interface ImportMeta {
    glob<T>(patterns: string | string[], options: { eager: true }): Record<string, T>;
  }
}
