import type { RuntimeInstallProblem } from '@suite/contracts';

/**
 * Why an install stopped (sites Phase 3 plan §3.1.3): the contract's install problem, and a short `detail` the core
 * wrote (a missing library's name, an HTTP status), never raw tool output.
 */
export class InstallError extends Error {
  constructor(
    readonly problem: RuntimeInstallProblem,
    message: string,
    readonly detail: string | null = null,
  ) {
    super(message);
    this.name = 'InstallError';
  }
}
