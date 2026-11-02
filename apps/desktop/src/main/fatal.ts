import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { brand } from '@suite/brand';
import { isRtlLanguage } from '@suite/contracts';
import { app, BrowserWindow, clipboard } from 'electron';

import type { FatalInfo } from './core-supervisor';
import { language, t } from './strings';
import { showWindow, windowModeOptions, type WindowMode } from './test-hooks';

// The fatal screen (WP 1.8 item 2, spec 01 §9): shown when the core crashed a 4th time in 60 s. A small local page in
// its own window, with JavaScript off; its two buttons are links to a reserved, never-resolving host, and the main
// process cancels the navigation and acts on the path.

const ACTION_ORIGIN = 'https://fatal.invalid';

const escape = (text: string): string => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function fatalPageHtml(info: FatalInfo, copied: boolean): string {
  // The page is in the interface language (WP 5.22 §3.4), so its html says which, and its direction.
  const tag = language();
  return `<!doctype html><html lang="${escape(tag)}" dir="${isRtlLanguage(tag) ? 'rtl' : 'ltr'}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${escape(t('fatal.title'))}</title>
<style>
  :root { color-scheme: light dark; font: 14px/1.5 system-ui, sans-serif; }
  body { margin: 0; padding: 32px; background: Canvas; color: CanvasText; }
  h1 { font-size: 18px; margin: 0 0 12px; }
  .actions { display: flex; gap: 8px; margin-top: 20px; }
  a { padding: 6px 14px; border-radius: 6px; border: 1px solid GrayText; color: inherit; text-decoration: none; }
  a.primary { background: AccentColor; color: AccentColorText; border-color: AccentColor; }
  p.note { color: GrayText; }
</style></head>
<body><main data-testid="fatal.screen">
<h1>${escape(t('fatal.title'))}</h1>
<p>${escape(t('fatal.body', { crashes: info.crashes }))}</p>
${copied ? `<p class="note" data-testid="fatal.copied">${escape(t('fatal.copied'))}</p>` : ''}
<div class="actions">
<a href="${ACTION_ORIGIN}/copy" data-testid="fatal.copyDiagnostics">${escape(t('fatal.copyDiagnostics'))}</a>
<a href="${ACTION_ORIGIN}/restart" class="primary" data-testid="fatal.restart">${escape(t('fatal.restart'))}</a>
</div></main></body></html>`;
}

function tail(file: string, lines: number): string[] {
  try {
    return existsSync(file) ? readFileSync(file, 'utf8').trimEnd().split('\n').slice(-lines) : [];
  } catch {
    return [];
  }
}

/** A text bundle for bug reports. Logs are redacted when written (spec 01 §4.10), so they are safe to copy. */
export function fatalDiagnostics(info: FatalInfo, logsDir: string): string {
  return [
    `${brand.name} ${app.getVersion()} (Electron ${process.versions.electron})`,
    `OS: ${process.platform} ${os.release()} ${process.arch}`,
    `Core crashes: ${info.crashes} in the last 60 s; last exit code ${info.lastExitCode ?? 'unknown'}`,
    '',
    '--- core.log (last 200 lines) ---',
    ...tail(path.join(logsDir, 'core.log'), 200),
    '',
    '--- main.log (last 200 lines) ---',
    ...tail(path.join(logsDir, 'main.log'), 200),
  ].join('\n');
}

export interface FatalScreen {
  close(): void;
}

export function showFatalScreen(options: {
  info: FatalInfo;
  logsDir: string;
  onRestart(): void;
  /** The clipboard; test builds pass a fake so tests never touch the user's clipboard. */
  writeClipboard?(text: string): void;
  /** The window's icon, where the platform takes it from the window (app-icon.ts). */
  icon?: string;
  /** How the window shows: `shown` except in test builds (test-hooks.ts). */
  mode: WindowMode;
}): FatalScreen {
  const { mode } = options;
  const window = new BrowserWindow(
    windowModeOptions(mode, {
      width: 560,
      height: 300,
      resizable: false,
      minimizable: false,
      title: t('fatal.title'),
      ...(options.icon ? { icon: options.icon } : {}),
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false },
    }),
  );
  // A shown window appears as it is created; the other modes create it hidden.
  if (mode !== 'shown') window.once('ready-to-show', () => showWindow(window, mode));
  const load = (copied: boolean): void => {
    void window.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(fatalPageHtml(options.info, copied))}`,
    );
  };
  // The page never navigates anywhere: every navigation is cancelled, and the two action links are acted on.
  window.webContents.on('will-navigate', (event, url) => {
    event.preventDefault();
    if (url === `${ACTION_ORIGIN}/copy`) {
      (options.writeClipboard ?? ((text) => clipboard.writeText(text)))(
        fatalDiagnostics(options.info, options.logsDir),
      );
      load(true);
    } else if (url === `${ACTION_ORIGIN}/restart`) {
      window.close();
      options.onRestart();
    }
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  load(false);
  return { close: () => (window.isDestroyed() ? undefined : window.close()) };
}
