import { computed, type ComputedRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useChangesStore } from '../stores/changes';
import { useServerPageStore } from '../stores/page';

/**
 * Why a button that changes the Server is off: a change is being planned or applied. Null while none is. The Server
 * page says it once above its tabs (UI clarity, pass 2), and each such button announces it (`disabledReason`).
 */
export function useChangesOff(): ComputedRef<string | null> {
  const { t } = useI18n();
  const changes = useChangesStore();
  const page = useServerPageStore();
  return computed(() =>
    changes.busy ? t('deploy.server.off.changes', { server: page.server?.name ?? '' }) : null,
  );
}
