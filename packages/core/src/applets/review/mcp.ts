import path from 'node:path';

import { SESSIONS_LIST_MAX } from '@suite/contracts';

import { defineMcpSources, type ProjectFinding, type ProjectFindings } from '#core/mcp-bridge/sources';
import type { CoreServices } from '#core/services';
import type { ReviewFindingRow, ReviewSessionRow } from '#core/store/types';
import { readEvidenceFile } from './evidence/files';

// WP 5.18 PR 8 (14.14c, plan §3.5.1): what review lends the MCP bridge, which finds this file by its name: a Project's
// findings, the one function the bridge reads review through. Findings of review sessions with the Project's id,
// straight from the store: it never starts review's service, whose watcher polls the code hosts, and it changes
// nothing, not even a screenshot row whose file is gone (review's own reads drop those). The evidence folder is the
// one review's service uses (service.ts).

export function findingsForProject(
  core: Pick<CoreServices, 'store' | 'paths'>,
  projectId: string,
): ProjectFindings {
  const { store } = core;
  const evidenceDir = path.join(core.paths.dataDir, 'review', 'evidence');

  const entry = (session: ReviewSessionRow, finding: ReviewFindingRow): ProjectFinding => {
    const step = session.steps.find((each) => each.id === finding.stepId);
    return {
      finding,
      pull: { number: session.number, title: session.title },
      step: step ? { title: step.title } : null,
    };
  };

  return {
    list({ pull, limit }) {
      // The newest SESSIONS_LIST_MAX sessions, as review's own lists.
      const found = store.reviewSessions
        .list({}, SESSIONS_LIST_MAX)
        .filter(
          (session) => session.projectId === projectId && (pull === undefined || session.number === pull),
        )
        .flatMap((session) =>
          store.reviewFindings.summaries(session.id).map((summary) => ({ session, summary })),
        );
      // Ids are UUIDv7s, so they break a tie in the order they were made.
      found.sort(
        (a, b) =>
          b.summary.createdAt.localeCompare(a.summary.createdAt) || b.summary.id.localeCompare(a.summary.id),
      );
      return found.slice(0, limit).flatMap(({ session, summary }) => {
        const row = store.reviewFindings.get(summary.id);
        return row ? [entry(session, row)] : [];
      });
    },

    get(findingId) {
      const row = store.reviewFindings.get(findingId);
      const session = row && store.reviewSessions.get(row.sessionId);
      return row && session?.projectId === projectId ? entry(session, row) : null;
    },

    async screenshot(finding, { maxBytes, mimes }) {
      const row = finding.evidenceId === null ? null : store.reviewEvidence.get(finding.evidenceId);
      if (!row || row.bytes > maxBytes) return null;
      const mime = mimes.find((each) => each === row.mime);
      if (mime === undefined) return null;
      try {
        const bytes = await readEvidenceFile(evidenceDir, row);
        return bytes && { mime, bytes };
      } catch {
        // A file that can't be read is no screenshot; the finding still is one.
        return null;
      }
    },
  };
}

export default defineMcpSources({ findings: findingsForProject });
