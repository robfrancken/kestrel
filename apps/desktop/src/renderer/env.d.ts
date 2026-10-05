export {};

declare global {
  interface Window {
    /** Temporary bootstrap API from the WP 0.1 preload; WP 1.8 replaces it with window.suite (spec 02 §10). */
    suiteBootstrap: { requestCorePort(): void };
  }
}
