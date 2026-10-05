// Pure security decisions (WP 1.8 item 9, spec 01 §7), unit-tested here and applied by security.ts.

/** DevTools: on in development, off in packaged builds unless SUITE_DEBUG=1. */
export function devToolsAllowed(options: {
  isPackaged: boolean;
  env: Record<string, string | undefined>;
}): boolean {
  return !options.isPackaged || options.env['SUITE_DEBUG'] === '1';
}

/**
 * Permission requests are denied. The one exception is the app's own clipboard use from its windows (the shell's
 * clipboard service reads and writes text), since the app loads no remote content.
 */
export function isPermissionAllowed(permission: string, fromAppWindow: boolean): boolean {
  return fromAppWindow && (permission === 'clipboard-read' || permission === 'clipboard-sanitized-write');
}
