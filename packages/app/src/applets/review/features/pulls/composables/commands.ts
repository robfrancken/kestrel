import {
  Bug,
  ClipboardCheck,
  ExternalLink,
  FolderDown,
  FolderGit2,
  RefreshCw,
  RotateCcw,
  Send,
} from '@lucide/vue';

import { gate } from '#app/shell/gate';
import type { CommandDefinition, HandoffArgs } from '#app/shell/types';
import { useEvidenceStore } from '../stores/evidence';
import { useFindingsStore } from '../stores/findings';
import { useReviewStore } from '../stores/review';
import { useSessionStore } from '../stores/session';
import { headMoved } from './model';

// The applet's commands (review design §4.1). Sign-in is the accounts feature's (`accounts.signIn`, `accounts.manage`).

const store = (): ReturnType<typeof useReviewStore> => useReviewStore();
const sessions = (): ReturnType<typeof useSessionStore> => useSessionStore();

const hasSession = (): boolean => sessions().session !== null;

/** A session that can still be signed off: open, or submitted and signed off again. */
const signable = (): boolean => {
  const session = sessions().session;
  return session !== null && session.state !== 'superseded';
};

export function pullsCommands(): CommandDefinition<unknown>[] {
  return [
    {
      id: 'review.testPullRequest',
      title: 'review.command.testPullRequest',
      category: 'review.category',
      icon: ClipboardCheck,
      palette: false,
      handoff: {
        kinds: [],
        describe: (payload, t) => t('review.handoff.describe', payload as { pr: string }),
      },
      run: (args) => store().testPullRequest(args as HandoffArgs<{ pr: string }>),
    },
    // WP 14.14b (2.35.0, final): the finding view, and nothing more; never from a link (`link: false`).
    {
      id: 'review.openFinding',
      title: 'review.command.openFinding',
      category: 'review.category',
      icon: Bug,
      palette: false,
      handoff: {
        kinds: [],
        describe: (_payload, t) => t('review.handoff.openFinding'),
      },
      run: async (args) => {
        const { findingId } = (args as HandoffArgs<{ findingId: string }>).payload;
        await store().context().commands.execute('app.switchApplet', { appletId: 'review' });
        await useFindingsStore().open(findingId);
      },
    },
    {
      id: 'review.refresh',
      title: 'review.command.refresh',
      category: 'review.category',
      icon: RefreshCw,
      ...gate([() => store().repository !== null, 'review.whyNot.noRepository']),
      run: () => store().refresh(),
    },
    {
      id: 'review.chooseRepository',
      title: 'review.command.chooseRepository',
      category: 'review.category',
      icon: FolderGit2,
      run: () => {
        store().chooseOpen = true;
      },
    },
    {
      id: 'review.finish',
      title: 'review.command.finish',
      category: 'review.category',
      icon: Send,
      keybinding: { key: 'Mod+Enter' },
      ...gate([hasSession, 'review.whyNot.noSession'], [signable, 'review.whyNot.superseded']),
      // Phase 3 plan §3.2.1: an exploratory session wraps up with one comment instead of a sign-off.
      run: () => {
        if (!signable()) return;
        if (sessions().session?.explore) sessions().wrapUpOpen = true;
        else sessions().finishOpen = true;
      },
    },
    {
      id: 'review.openOnGitHub',
      title: 'review.command.openOnGitHub',
      category: 'review.category',
      icon: ExternalLink,
      when: () => sessions().detail !== null,
      run: async () => {
        const url = sessions().detail?.url;
        if (url) await store().openLink(url);
      },
    },
    {
      id: 'review.startOver',
      title: 'review.command.startOver',
      category: 'review.category',
      icon: RotateCcw,
      // The checks stop at the first that fails, so the second has a session.
      ...gate(
        [hasSession, 'review.whyNot.noSession'],
        [() => headMoved(sessions().session!), 'review.whyNot.headSame'],
      ),
      run: () => sessions().askStartOver(),
    },
    {
      // Review Phase 2 plan §3.4: the session's screenshots and a report, into a folder the user chooses.
      id: 'review.exportEvidence',
      title: 'review.command.exportEvidence',
      category: 'review.category',
      icon: FolderDown,
      when: () => sessions().session !== null && useEvidenceStore().items.length > 0,
      run: () => useEvidenceStore().exportAll(),
    },
  ];
}
