// Vite's import.meta.glob (spec 01 §3.2), which Vite and Vitest compile. Declared here rather than through
// vite/client, and imported by the file that uses it, so every program that compiles mock-core sees it.
export {};

declare global {
  interface ImportMeta {
    glob<T>(patterns: string | string[], options: { eager: true }): Record<string, T>;
  }
}
