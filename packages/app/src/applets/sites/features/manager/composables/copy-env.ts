import { serviceEnvText, type ServiceEnvLine } from '@suite/contracts';

import { manager, tryCore } from './context';

// Copy for the .env lines a native instance or a generated service shows (local sites design §8; B8, 2.78.0): the
// window puts them on the clipboard itself, unless a line is hidden (an S3 service's secret key), whose value only the
// core holds: it then fills it in and hands the text to main's clipboard, so the key never reaches this window.

/** Copies the lines and says so; `keys` is the locale namespace of the toasts (`<keys>.copied`, `<keys>.copyFailed`). */
export async function copyEnvLines(lines: readonly ServiceEnvLine[], keys: string): Promise<void> {
  const ctx = manager();
  if (lines.some((line) => line.hidden === true)) {
    const done = await tryCore(`${keys}.copyFailed`, () =>
      ctx.core.sites.services.copyEnv({ lines: [...lines] }),
    );
    if (done === undefined) return;
    if (!done.copied) {
      ctx.toasts.show({ kind: 'error', title: ctx.i18n.t(`${keys}.copyFailed`) });
      return;
    }
  } else {
    await ctx.platform.clipboard.writeText(serviceEnvText(lines));
  }
  ctx.toasts.show({ kind: 'success', title: ctx.i18n.t(`${keys}.copied`) });
}
