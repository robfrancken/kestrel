/// <reference types="vite/client" />
import type { ConnectionDraft, PreloadApi, TestResult } from '@suite/contracts';

export {};

declare global {
  interface Window {
    /** The preload API (spec 02 §10). */
    suite?: PreloadApi;
    /** Test builds only (SUITE_TEST=1): the preload's hooks into the main process. */
    suiteTestHooks?: { crashCore(): Promise<void>; metrics(): Promise<unknown> };
    /** Test builds only: what the E2E tests read from the renderer. */
    suiteTest?: RendererTestHooks;
  }

  interface RendererTestHooks {
    /** The shell's core client status, or null before (or without) a mounted shell. */
    coreStatus(): string | null;
    /** The error code that stopped the shell from mounting, or null. */
    mountError(): string | null;
    /** `drivers.list` over a fresh window port: the engines the core offers. */
    drivers(): Promise<string[]>;
    /** `connections.test` over a fresh window port: whether the driver loads and connects (WP 5.4, DuckDB). */
    testConnection(draft: ConnectionDraft): Promise<TestResult>;
    crashCore(): Promise<void>;
    metrics(): Promise<unknown>;
  }
}
