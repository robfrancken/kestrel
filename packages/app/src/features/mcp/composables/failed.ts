import { useI18n } from 'vue-i18n';

import { errorText } from '#app/shared/error-text';
import { useShell } from '#app/shell/use-shell';

/** A toast for a change the core refused, with its message. */
export function useFailedToast(): (cause: unknown) => void {
  const shell = useShell();
  const { t } = useI18n();
  return (cause) =>
    shell.toasts.show({
      kind: 'error',
      title: t('mcp.saveFailed'),
      ...(cause instanceof Error ? { description: errorText(cause, shell.i18n) } : {}),
    });
}
