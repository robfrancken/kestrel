import { STEP_SUGGEST_LIMITS, type AiContextPreview } from '@suite/contracts';

import type { OriginPort } from '#core/services';
import { cutUtf8 } from '#core/util/utf8';
import { requireHost, type ReviewDeps } from './deps';
import type { Sessions } from './sessions';

// Review Phase 3 plan §3.2.4 (WP 5.16, 2.71.0): steps suggested by AI from the pull request. Review reads the pull
// request again and hands the AI layer four things, and nothing else: its title, its body cut at 8 KiB, its changed
// file names (the first 300, from the code host's comparison of the base with the tested commit) and the session's step
// titles. Never code, `.env`, a token, evidence, a capture or a note. The AI layer answers what it would send, always
// for review; ai.complete sends exactly that. Never auto-approving, by structure: the suggester gets only that input
// and the asking window, none of review's services, so nothing it answers can submit, withdraw, post or set a result.

/** What a suggestion may be built from. */
export interface StepSuggestInput {
  title: string;
  body: string;
  files: string[];
  steps: string[];
}

/** The AI layer's side (core/src/ai, `stepsContext`): what it would send for `input`, kept for `origin`. */
export interface StepSuggester {
  preview(input: StepSuggestInput, origin: OriginPort): AiContextPreview;
}

export interface Suggest {
  suggest(sessionId: string, origin: OriginPort, signal: AbortSignal): Promise<AiContextPreview>;
}

export function createSuggest(deps: ReviewDeps, sessions: Pick<Sessions, 'live'>): Suggest {
  return {
    async suggest(sessionId, origin, signal) {
      const row = sessions.live(sessionId);
      const { account, api } = requireHost(deps, row.repository.host);
      const pull = await api.pull(account.id, row.repository, row.number, signal);
      // The files are a help, not the point: a comparison the host can't make sends none.
      const files = await api
        .branch(account.id, row.repository, row.currentBaseRef ?? row.baseRef, signal)
        .then((base) => api.compare(account.id, row.repository, base.sha, row.testedSha, signal))
        .then((comparison) => comparison.files.slice(0, STEP_SUGGEST_LIMITS.files))
        .catch(() => []);
      signal.throwIfAborted();
      return deps.suggester.preview(
        {
          title: pull.title,
          body: cutUtf8(pull.body, STEP_SUGGEST_LIMITS.body),
          files,
          steps: row.steps.map((step) => step.title),
        },
        origin,
      );
    },
  };
}
