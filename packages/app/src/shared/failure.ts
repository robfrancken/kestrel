import type { SuiteError } from '@suite/contracts';

/** An action that failed, for ErrorDialog: what failed, then the error itself (WP 3.6, CONS-16). */
export interface Failure {
  /** What failed, as a sentence: "Couldn't reopen local.sqlite". */
  title: string;
  error: SuiteError;
}
