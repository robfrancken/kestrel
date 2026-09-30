export {};

declare global {
  interface Window {
    /** Temporary bootstrap API from the WP 0.1 preload; WP 1.8 replaces it with window.freeTable (spec 02 §10). */
    freeTableBootstrap: { requestCorePort(): void };
  }
}
