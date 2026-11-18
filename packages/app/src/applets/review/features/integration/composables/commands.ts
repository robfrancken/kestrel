import { BadgeCheck, ClipboardCheck } from '@lucide/vue';

import type { CommandDefinition, HandoffArgs } from '#app/shell/types';
import { refOf, useApprovalStore, type ApprovalPayload } from '../stores/approval';
import { integration } from './context';
import { testVerb, type VerbArgs } from './verb';
import { sha7 } from './view';

// The integration feature's commands (review Phase 2 plan §3.8): the palette verb "test" and the approval view's
// hand-off. Both open UI and read; neither starts a session, a run or a post.

export function integrationCommands(): CommandDefinition<unknown>[] {
  return [
    {
      id: 'review.test',
      title: 'review.command.test',
      category: 'review.category',
      icon: ClipboardCheck,
      palette: false,
      verb: { phrase: 'review.verb.test', argument: { placeholder: 'review.verb.argument' } },
      run: (args) => testVerb(integration(), args as VerbArgs),
    },
    {
      // Deploy's plan row and the merge notification: whether a commit was signed off.
      id: 'review.approvalFor',
      title: 'review.command.approvalFor',
      category: 'review.category',
      icon: BadgeCheck,
      palette: false,
      handoff: {
        kinds: [],
        describe: (payload, t) => {
          const ref = refOf(payload as ApprovalPayload);
          return 'sha' in ref
            ? t('review.approval.describe.sha', { sha: sha7(ref.sha) })
            : t('review.approval.describe.branch', { branch: ref.branch });
        },
      },
      run: (args) => useApprovalStore().show(args as HandoffArgs<ApprovalPayload>),
    },
  ];
}
