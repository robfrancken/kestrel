import type { EvidenceMime } from '@suite/contracts';

import type { CoreServices } from '#core/services';
import type { ReviewFindingRow } from '#core/store/types';

// WP 5.18 plan §3.5: what an applet lends the bridge for a source, from `src/applets/<id>/mcp.ts`. Code outside
// src/applets never imports an applet (spec 01 §3.3), so the bridge finds these as the core finds release gates
// (applets.ts), and the applets import only this file.

/** review's findings of one Project (plan §3.5.1). */
export interface ProjectFinding {
  finding: ReviewFindingRow;
  pull: { number: number; title: string };
  /** The step's title as its session has it; null once the step is gone from it. */
  step: { title: string } | null;
}

export interface ProjectFindings {
  /** Newest first, at most `limit`; with `pull`, that one's only. */
  list(options: { pull?: number; limit: number }): ProjectFinding[];
  /** null for an unknown id and for a finding of no Project or another one alike. */
  get(findingId: string): ProjectFinding | null;
  /** The finding's screenshot when it is kept, of a type in `mimes` and at most `maxBytes`; else null. */
  screenshot<M extends EvidenceMime>(
    finding: ReviewFindingRow,
    accept: { maxBytes: number; mimes: readonly M[] },
  ): Promise<{ mime: M; bytes: Uint8Array } | null>;
}

/** The sources applets lend, each by one applet. Read-only: none changes what it reads. */
export interface McpSources {
  findings?: (core: Pick<CoreServices, 'store' | 'paths'>, projectId: string) => ProjectFindings;
}

export type McpSourceModule = { default?: McpSources };

/** Declares an applet's `mcp.ts`. */
export const defineMcpSources = (sources: McpSources): McpSources => sources;
