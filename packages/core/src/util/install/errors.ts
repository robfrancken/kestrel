import type { RuntimeInstallProblem } from '@suite/contracts';

// Why an install stopped (sites Phase 3 plan §3.1.3; shared with WP 5.2's driver installs): a problem the caller's
// contract names, and a short `detail` the core wrote (a missing library's name, an HTTP status), never raw tool
// output. The download and the unpack fail only with an archive problem; each caller adds its own (sites' probe, a
// driver's manifest).

/** What a download or an unpack can fail with. Both sites' runtime problems and 5.2's install problems contain these. */
export const ARCHIVE_PROBLEMS = [
  'network',
  'sizeMismatch',
  'checksumMismatch',
  'unsafeArchive',
  'diskFull',
  'extractorMissing',
] as const satisfies readonly RuntimeInstallProblem[];
export type ArchiveProblem = (typeof ARCHIVE_PROBLEMS)[number];

export class InstallError<P extends string = ArchiveProblem> extends Error {
  constructor(
    readonly problem: P,
    message: string,
    readonly detail: string | null = null,
  ) {
    super(message);
    this.name = 'InstallError';
  }
}
