import { createHash } from 'node:crypto';

import { withBrand } from '@suite/brand';
import { suiteError, type MainMethods, type SuiteErrorException } from '@suite/contracts';

import type { MainClient } from '#core/services';
import type { AppStore } from '#core/store/types';
import { askOnce, REVIEW_LIMIT, type Refusal } from './ask-once';

// ROB-121: a program the user configured (a transfer tool in transfer.toolPaths, code.phpBinary, shell.editorCommand)
// runs only after the user approved it in main's "Run a program?" box, the first time and after every change. Settings
// can come from an imported file, so a configured path alone is no consent. Programs the core finds itself (PATH, the
// usual install folders) never ask. The approval is keyed by the path as configured, links not resolved: a package
// manager's upgrade repoints its links (Homebrew's bin/pg_dump → Cellar/<version>/…) without asking again, and a
// renderer can't repoint a link. Approvals share the pre-connect command's table, which no RPC method writes.

export interface ProgramUse {
  use: MainMethods['main.confirmProgram']['params']['use'];
  /** The tool's name ('pg_dump'); '' for PHP and the editor. */
  name: string;
  /** The absolute path, as configured or found on PATH. */
  program: string;
  /** The editor: [its command template]; [] otherwise. */
  args: readonly string[];
}

export interface ProgramContext {
  /** The asking window, which parents the box; null shows it on the focused one. */
  windowId: string | null;
  /** Aborts the question; the box closes. */
  signal?: AbortSignal;
}

export interface ProgramDeps {
  store: Pick<AppStore, 'programApprovals'>;
  main: MainClient;
}

/** The key of the user's approval: SHA-256 of JSON ['program', use, name, program, args]. */
export const programHash = ({ use, name, program, args }: ProgramUse): string =>
  createHash('sha256')
    .update(JSON.stringify(['program', use, name, program, args]))
    .digest('hex');

/** What a declined program is called in its error: the tool's name, PHP or your editor. */
const label = (use: ProgramUse): string =>
  use.use === 'php' ? 'PHP' : use.use === 'editor' ? 'your editor' : use.name;

/** The errors, each with `data.use`; they name the tool, never the path or the arguments. */
const refusal =
  (use: ProgramUse) =>
  (reason: Refusal): SuiteErrorException => {
    const data = { use: use.use };
    switch (reason) {
      case 'CANCELLED':
        return suiteError('CANCELLED', 'Running the program was cancelled', { data });
      case 'PROMPT_CANCELLED':
        return suiteError('PROMPT_CANCELLED', `Run a program? was declined for ${label(use)}`, { data });
      case 'declinedBefore':
        return suiteError('PROMPT_CANCELLED', `Run a program? was declined for ${label(use)}`, {
          hint: withBrand('Change the setting, or restart {brand} to be asked again'),
          data,
        });
      case 'UNSUPPORTED':
        return suiteError('UNSUPPORTED', 'Running a configured program needs the confirmation dialog', {
          data,
        });
      case 'tooLongToConfirm':
        return suiteError(
          'INVALID_INPUT',
          `The program is too long to review before it runs (${REVIEW_LIMIT})`,
          {
            hint: 'Give a shorter path to the program.',
            data: { ...data, reason },
          },
        );
    }
  };

/**
 * Returns once the configured program is approved: at once when it was before, otherwise after the user chose Run in
 * `main.confirmProgram`, and only then stores its hash. Rejects PROMPT_CANCELLED when the user declined ("Run a
 * program? was declined for pg_dump"), and without asking, with a hint, when they did earlier in the core's session;
 * CANCELLED when `signal` aborts, UNSUPPORTED when main can't ask (no main process), INVALID_INPUT without asking when
 * the box couldn't show it all.
 */
export function ensureProgramApproved(
  use: ProgramUse,
  context: ProgramContext,
  deps: ProgramDeps,
): Promise<void> {
  const params = {
    windowId: context.windowId,
    use: use.use,
    name: use.name,
    program: use.program,
    args: [...use.args],
  };
  return askOnce(
    {
      hash: programHash(use),
      shown: [use.program, ...use.args],
      signal: context.signal,
      ask: (signal) => deps.main.main.confirmProgram(params, { signal }),
      refused: refusal(use),
    },
    deps.store,
  );
}

/** Asks for one configured program; what the code that runs one is given. */
export type ApproveProgram = (use: ProgramUse) => Promise<void>;

/** `ensureProgramApproved` for the asking window, with the core's store and main. */
export const programApprover =
  (context: ProgramContext, deps: ProgramDeps): ApproveProgram =>
  (use) =>
    ensureProgramApproved(use, context, deps);
