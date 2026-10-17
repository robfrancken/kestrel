import { suiteError, type MainMethods, type SuiteErrorException } from '@suite/contracts';

import type { MainClient } from '#core/services';
import type { AppStore } from '#core/store/types';
import { clampText } from '#core/timeline/text';
import { invocationHash, type Invocation } from './command';

// Database 1.x amendment 2: a new or changed pre-connect command runs only after the user approved it in main's
// native dialog. Renderers have no route to `main.*`, so a compromised one can neither show nor answer the dialog,
// and approvals live in a core-only table that no RPC method writes. They are keyed by the invocation hash alone:
// the user approved exactly that program, those arguments, variables and folder (SUITE_DB_* ties it to the
// destination). Without a main process nothing is approved, so nothing runs.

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
  store: Pick<AppStore, 'preConnectApprovals'>;
  main: MainClient;
}

const failure = (
  code: 'CANCELLED' | 'PROMPT_CANCELLED' | 'UNSUPPORTED',
  message: string,
): SuiteErrorException => suiteError(code, message, { data: { phase: 'preConnect' } });

const cancelled = () => failure('CANCELLED', 'The pre-connect command was cancelled');

/**
 * Returns once `invocation` is approved: at once when its hash was approved before, otherwise after the user chose
 * Run in `main.confirmCommand` (which closes when `signal` aborts), and only then stores the hash. Rejects, each with
 * `data.phase: 'preConnect'` and never the arguments or variables: PROMPT_CANCELLED when the user declined,
 * CANCELLED when `signal` aborts, UNSUPPORTED when main can't ask (no main process, or any other failure).
 */
export async function ensureApproved(
  invocation: Invocation,
  context: ConfirmContext,
  deps: ConfirmDeps,
): Promise<void> {
  const { signal } = context;
  if (signal.aborted) throw cancelled();
  const hash = invocationHash(invocation);
  if (deps.store.preConnectApprovals.has(hash)) return;

  const params: ConfirmParams = {
    windowId: context.windowId,
    connectionName: clampText(context.connectionName, CONNECTION_NAME_MAX),
    destination: clampText(context.destination, DESTINATION_MAX),
    program: invocation.program,
    args: invocation.args,
    env: invocation.env, // the user's variables; SUITE_DB_* follow from the destination
    cwd: invocation.cwd,
  };
  // The production client doesn't validate results, so the answer is typed loosely and only `true` approves.
  let confirmed: unknown;
  try {
    ({ confirmed } = await deps.main.main.confirmCommand(params, { signal }));
  } catch {
    if (signal.aborted) throw cancelled();
    // Main's error is dropped: whatever it says, the command can't be approved here.
    throw failure('UNSUPPORTED', 'Running a pre-connect command needs the confirmation dialog');
  }
  if (signal.aborted) throw cancelled();
  if (confirmed !== true) throw failure('PROMPT_CANCELLED', "The pre-connect command wasn't approved");
  deps.store.preConnectApprovals.add(hash);
}
