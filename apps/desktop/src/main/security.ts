import { app, session, type WebContents } from 'electron';

import { isAllowedExternalUrl } from './dialog-options';
import { openExternalUrl } from './open-external';
import { isPermissionAllowed } from './security-policy';

// Security hardening (WP 1.8 item 9, spec 01 §7) for every web contents the app creates: no navigation away from
// the app, no new windows (https links open in the system browser), no webviews, and permission requests denied.
// The renderer's CSP is in src/renderer/index.html; each window's webPreferences are in windows.ts.

/** Must run before the app is ready. */
export function enableSandbox(): void {
  app.enableSandbox();
}

/**
 * Refuses navigation away, popups (https links open in the system browser) and webviews in `contents`. The one
 * exception (review Phase 3 plan §3.1.3) is a review window's site view, whose navigation its own handlers judge
 * against the window's lists. It is decided when the event fires, since the review window registers its view just
 * after Electron creates it; anything else, the site's DevTools front end included, stays refused. The site view's
 * popups are denied here too until the review window sets its own handler.
 */
export function hardenContents(
  contents: WebContents,
  isReviewSite: (contents: WebContents) => boolean,
): void {
  // Same-document changes (the app's hash routes) don't fire will-navigate; anything else would leave the app.
  contents.on('will-navigate', (event) => {
    if (!isReviewSite(contents)) event.preventDefault();
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    if (!isReviewSite(contents) && isAllowedExternalUrl(url) && new URL(url).protocol === 'https:')
      void openExternalUrl(url);
    return { action: 'deny' };
  });
}

export function hardenWebContents(options: {
  isAppContents: (contents: WebContents) => boolean;
  isReviewSite: (contents: WebContents) => boolean;
}): void {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((contents, permission, callback) =>
    callback(isPermissionAllowed(permission, options.isAppContents(contents))),
  );
  ses.setPermissionCheckHandler((contents, permission) =>
    isPermissionAllowed(permission, contents !== null && options.isAppContents(contents)),
  );

  app.on('web-contents-created', (_event, contents) => hardenContents(contents, options.isReviewSite));
}
