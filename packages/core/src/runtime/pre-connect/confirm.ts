import { suiteError, type MainMethods, type SuiteErrorException } from '@suite/contracts';

import type { MainClient } from '#core/services';
import type { AppStore } from '#core/store/types';
import { clampText } from '#core/timeline/text';
import { invocationHash, type Invocation } from './command';

// Database 1.x amendment 2: a new or changed pre-connect command runs only after the user approved it in main's
// native dialog. Renderers have no route to `main.*`, so a compromised one can neither show nor answer the dialog,
// and approvals live in a core-only table that no RPC method writes. They are keyed by the invocation hash alone:
// the user approved exactly that program, those arguments, variables and folder (SUITE_DB_* ties it to the
// destination). Without a main process nothing is approved, so nothing runs. A native message box doesn't scroll, so
// an invocation too long to review is refused before anything is asked.

type ConfirmParams = MainMethods['main.confirmCommand']['params'];

/** The contract's limits on the dialog's context. */
const CONNECTION_NAME_MAX = 200;
const DESTINATION_MAX = 1_000;

/** The most a dialog may show: characters and lines of the pieces it lists (an `Approval`'s `shown`). */
const CONFIRM_MAX_CHARACTERS = 2_048;
const CONFIRM_MAX_LINES = 40;

export interface ConfirmContext {
  connectionName: string;
  /** 'user@host:port/database' from the configured values; for context only. */
  destination: string;
  /** Parents the dialog; null shows it app-modal. */
  windowId: string | null;
  signal: AbortSignal;
}

export interface ConfirmDeps {
  store: Pick<AppStore, 'programApprovals'>;
  main: MainClient;
}

/** How an approval can fail; each caller words its own error (`askOnce`). */
export type Refusal = 'CANCELLED' | 'PROMPT_CANCELLED' | 'UNSUPPORTED' | 'tooLongToConfirm';

/** The most a dialog may show, for `tooLongToConfirm` messages. */
export const REVIEW_LIMIT = `over ${CONFIRM_MAX_CHARACTERS.toLocaleString('en')} characters or ${CONFIRM_MAX_LINES} lines`;

export interface Approval {
  /** The key the user's Run is stored under in `program_approvals`. */
  hash: string;
  /** What main's dialog lists, each on its own line. */
  shown: readonly string[];
  /** Aborts the question; the dialog closes. */
  signal: AbortSignal | undefined;
  /** Shows main's dialog. */
  ask(signal: AbortSignal | undefined): Promise<{ confirmed: unknown }>;
  /** The error for each way the approval can fail. */
  refused(reason: Refusal): SuiteErrorException;
}

/** Whether a dialog could show all of `shown` at once (security review M1; the schemas allow far more). */
function reviewable(shown: readonly string[]): boolean {
  const characters = shown.reduce((sum, piece) => sum + piece.length, 0);
  return shown.length <= CONFIRM_MAX_LINES && characters <= CONFIRM_MAX_CHARACTERS;
}

/**
 * The approve-once core of the pre-connect command and the configured programs (ROB-121): returns at once when the
 * hash was approved before, otherwise after the user chose Run in main's dialog, and only then stores the hash.
 * Rejects `refused('tooLongToConfirm')` without asking when the dialog would show over 2,048 characters or 40 lines,
 * PROMPT_CANCELLED when the user declined, CANCELLED when `signal` aborts, UNSUPPORTED when main can't ask (no main
 * process, or any other failure).
 */
export async function askOnce(approval: Approval, store: Pick<AppStore, 'programApprovals'>): Promise<void> {
  const { signal } = approval;
  if (signal?.aborted) throw approval.refused('CANCELLED');
  // Before the approvals: what no one could review never runs.
  if (!reviewable(approval.shown)) throw approval.refused('tooLongToConfirm');
  if (store.programApprovals.has(approval.hash)) return;
  // The production client doesn't validate results, so the answer is typed loosely and only `true` approves.
  let confirmed: unknown;
  try {
    ({ confirmed } = await approval.ask(signal));
  } catch {
    if (signal?.aborted) throw approval.refused('CANCELLED');
    // Main's error is dropped: whatever it says, nothing can be approved here.
    throw approval.refused('UNSUPPORTED');
  }
  if (signal?.aborted) throw approval.refused('CANCELLED');
  if (confirmed !== true) throw approval.refused('PROMPT_CANCELLED');
  store.programApprovals.add(approval.hash);
}

/** The pre-connect command's errors, each with `data.phase: 'preConnect'` and never the arguments or variables. */
function refused(reason: Refusal): SuiteErrorException {
  const data = { phase: 'preConnect' };
  switch (reason) {
    case 'CANCELLED':
      return suiteError('CANCELLED', 'The pre-connect command was cancelled', { data });
    case 'PROMPT_CANCELLED':
      return suiteError('PROMPT_CANCELLED', "The pre-connect command wasn't approved", { data });
    case 'UNSUPPORTED':
      return suiteError('UNSUPPORTED', 'Running a pre-connect command needs the confirmation dialog', {
        data,
      });
    case 'tooLongToConfirm':
      return suiteError(
        'INVALID_INPUT',
        `The pre-connect command is too long to review before it runs (${REVIEW_LIMIT})`,
        {
          hint: 'Put the command and its arguments in a script file, and make that the command.',
          data: { ...data, reason },
        },
      );
  }
}

/** What main's dialog lists, each on its own line: the program, each argument, the folder and each `NAME=value`. */
const shownPieces = (invocation: Invocation): string[] => [
  invocation.program,
  ...invocation.args,
  invocation.cwd,
  ...Object.entries(invocation.env).map(([name, value]) => `${name}=${value}`),
];

/**
 * Returns once `invocation` is approved: at once when its hash was approved before, otherwise after the user chose
 * Run in `main.confirmCommand` (which closes when `signal` aborts), and only then stores the hash. Rejects, each with
 * `data.phase: 'preConnect'` and never the arguments or variables: INVALID_INPUT (`data.reason: 'tooLongToConfirm'`)
 * without asking when the dialog would show over 2,048 characters or 40 lines, PROMPT_CANCELLED when the user
 * declined, CANCELLED when `signal` aborts, UNSUPPORTED when main can't ask (no main process, or any other failure).
 */
export async function ensureApproved(
  invocation: Invocation,
  context: ConfirmContext,
  deps: ConfirmDeps,
): Promise<void> {
  const params: ConfirmParams = {
    windowId: context.windowId,
    connectionName: clampText(context.connectionName, CONNECTION_NAME_MAX),
    destination: clampText(context.destination, DESTINATION_MAX),
    program: invocation.program,
    args: invocation.args,
    env: invocation.env, // the user's variables; SUITE_DB_* follow from the destination
    cwd: invocation.cwd,
  };
  await askOnce(
    {
      hash: invocationHash(invocation),
      shown: shownPieces(invocation),
      signal: context.signal,
      ask: (signal) => deps.main.main.confirmCommand(params, { signal }),
      refused,
    },
    deps.store,
  );
}
