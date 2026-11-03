import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { OpenRequest } from '@suite/contracts';

// Command-line and file opening (WP 1.8 item 8): argv on first launch and from a second instance, and macOS
// `open-file` and `open-url` (the app's link scheme, suite principles §5.2), become OpenRequests (spec 02 §10) for the
// focused window. A window gets them only once its page
// subscribed (`window.onOpenRequest`); until then they wait, so a request at launch is not lost.

/** A scheme followed by `//`; keeps a Windows drive path (`C:\…`) a file. */
const URL_LIKE = /^[a-z][a-z0-9+.-]+:\/\//i;

export function parseOpenRequests(
  argv: readonly string[],
  options: { cwd: string; isPackaged: boolean },
): OpenRequest[] {
  // Skip the executable, and in development the app path Electron was started with: the first argument that is
  // not a flag (Chromium may put its own flags before it in a second instance's argv).
  let skipAppPath = !options.isPackaged;
  const requests: OpenRequest[] = [];
  for (const arg of argv.slice(1)) {
    if (arg === '' || arg.startsWith('-')) continue;
    if (skipAppPath) {
      skipAppPath = false;
      continue;
    }
    if (/^file:\/\//i.test(arg)) {
      try {
        requests.push({ kind: 'file', path: path.resolve(fileURLToPath(arg)) });
      } catch {
        // Not a usable file URL: ignore it.
      }
    } else if (URL_LIKE.test(arg)) {
      // A link from outside the app is external, whatever it says about itself (UI clarity audit 2, item 28).
      requests.push({ kind: 'url', url: arg, source: 'external' });
    } else {
      requests.push({ kind: 'file', path: path.resolve(options.cwd, arg) });
    }
  }
  return requests;
}

/**
 * Whether to register the app's link scheme with the OS (suite principles §5.2): packaged builds only, never in
 * development or test runs (`SUITE_TEST=1`), which would take links from the installed app, unless
 * `SUITE_REGISTER_PROTOCOL=1`. A Windows development run registers Electron with the app path, as the OS must start it.
 */
export function protocolRegistration(options: {
  scheme: string;
  isPackaged: boolean;
  env: Record<string, string | undefined>;
  platform: NodeJS.Platform;
  execPath: string;
  argv: readonly string[];
}): { scheme: string; path?: string; args?: string[] } | null {
  const { scheme, env } = options;
  const forced = env['SUITE_REGISTER_PROTOCOL'] === '1';
  if (!forced && (!options.isPackaged || env['SUITE_TEST'] === '1')) return null;
  if (options.isPackaged || options.platform !== 'win32') return { scheme };
  const appPath = options.argv.slice(1).find((arg) => arg !== '' && !arg.startsWith('-'));
  return appPath === undefined
    ? { scheme }
    : { scheme, path: options.execPath, args: [path.resolve(appPath)] };
}

export interface OpenRequestRouter {
  /** Delivers to the focused window, or waits for one (creating it when there is none). */
  open(request: OpenRequest): void;
  /** The window's page subscribed: deliver what waited for it. */
  ready(windowId: string): void;
  closed(windowId: string): void;
  pending(windowId: string): OpenRequest[];
}

export function createOpenRequestRouter(options: {
  /** The window that should get a request now (focused, else last focused), or null when none is open. */
  target(): string | null;
  send(windowId: string, request: OpenRequest): void;
  /** Opens a window for requests that arrived with none open. */
  createWindow(): void;
}): OpenRequestRouter {
  const readyWindows = new Set<string>();
  const waiting = new Map<string, OpenRequest[]>();
  let orphans: OpenRequest[] = [];

  const enqueue = (windowId: string, requests: OpenRequest[]): void => {
    if (requests.length > 0) waiting.set(windowId, [...(waiting.get(windowId) ?? []), ...requests]);
  };

  return {
    open(request) {
      const target = options.target();
      if (target === null) {
        orphans.push(request);
        if (orphans.length === 1) options.createWindow();
      } else if (readyWindows.has(target)) {
        options.send(target, request);
      } else {
        enqueue(target, [request]);
      }
    },
    ready(windowId) {
      readyWindows.add(windowId);
      const queued = [...(waiting.get(windowId) ?? []), ...orphans];
      waiting.delete(windowId);
      orphans = [];
      for (const request of queued) options.send(windowId, request);
    },
    closed(windowId) {
      readyWindows.delete(windowId);
      // Requests that never reached a closed window go to the next window that is ready.
      orphans.push(...(waiting.get(windowId) ?? []));
      waiting.delete(windowId);
    },
    pending: (windowId) => [...(waiting.get(windowId) ?? [])],
  };
}
