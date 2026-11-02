import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { useSessionStore } from '../stores/session';
import { sha7 } from './model';
import { useHostText } from './nouns';

// Start over at the head (review design §4.1, §3.4; UI clarity audit items 52–53): the head-moved banner's press and
// the branch site's both ask first, as the checklist switch does, naming the commit the new session starts at: the
// pull request's head, whatever commit the branch site serves.

/** Asks, then starts the shown session over at its pull request's head. */
export function useStartOver(): () => Promise<void> {
  const { t } = useI18n();
  const ht = useHostText();
  const shell = useShell();
  const sessions = useSessionStore();
  return async () => {
    const shown = sessions.session;
    if (!shown) return;
    const head = sha7(shown.headSha);
    const confirmed = await shell.dialogs.confirm({
      title: t('review.startOver.title', { head }),
      message: ht('review.startOver.message', { head }),
      confirmLabel: t('review.startOver.confirm'),
    });
    if (confirmed) await sessions.startOver();
  };
}
