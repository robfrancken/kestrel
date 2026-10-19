import { withBrand } from '@suite/brand';
import { suiteError, type MainMethods, type SuiteErrorException } from '@suite/contracts';

import { askOnce, REVIEW_LIMIT, type Refusal } from '#core/programs/ask-once';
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

/** The pre-connect command's errors, each with `data.phase: 'preConnect'` and never the arguments or variables. */
function refused(reason: Refusal): SuiteErrorException {
  const data = { phase: 'preConnect' };
  switch (reason) {
    case 'CANCELLED':
      return suiteError('CANCELLED', 'The pre-connect command was cancelled', { data });
    case 'PROMPT_CANCELLED':
      return suiteError('PROMPT_CANCELLED', "The pre-connect command wasn't approved", { data });
    case 'declinedBefore':
      return suiteError('PROMPT_CANCELLED', "The pre-connect command wasn't approved", {
        hint: withBrand('Change the pre-connect command, or restart {brand} to be asked again'),
        data,
      });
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
 * declined, and without asking, with a hint, when they declined this invocation earlier in the core's session;
 * CANCELLED when `signal` aborts, UNSUPPORTED when main can't ask (no main process, or any other failure).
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
