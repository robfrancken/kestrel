import type { MainMethods } from '@suite/contracts';

import { confirmInBox, type ConfirmerDeps } from './confirm-command';
import { quoted, visible } from './dialog-text';
import { t, type StringKey } from './strings';

// ROB-121: the native "Run a program?" box that approves a configured program (a transfer tool, the PHP binary, the
// editor command) before its first run, and again when it changes (`main.confirmProgram`). Only the core can ask, as
// for the pre-connect command (confirm-command.ts): it names the program by its quoted, escaped path and says what it
// runs as. Cancel is the default; only Run approves.

type ProgramParams = MainMethods['main.confirmProgram']['params'];

/** The `main.confirmProgram` handler: `{ confirmed: true }` only when the user chose Run. */
export type ProgramConfirmer = (
  params: ProgramParams,
  signal: AbortSignal,
) => Promise<{ confirmed: boolean }>;

/** What the program runs as, by use. */
const MESSAGES: Record<ProgramParams['use'], StringKey> = {
  dumpTool: 'program.message.dumpTool',
  restoreTool: 'program.message.restoreTool',
  php: 'program.message.php',
  editor: 'program.message.editor',
  ssmPlugin: 'program.message.ssmPlugin',
};

/** The program, and the editor's command template when there is one, values quoted. */
function detail(params: ProgramParams): string {
  const sections = [
    [t('program.program'), quoted(params.program)],
    ...(params.args.length > 0 ? [[t('program.arguments'), ...params.args.map(quoted)]] : []),
  ];
  return sections.map((lines) => lines.join('\n')).join('\n\n');
}

/** Shows the "Run a program?" box (see `confirmInBox`). */
export function createProgramConfirmer(deps: ConfirmerDeps): ProgramConfirmer {
  return (params, signal) =>
    confirmInBox(
      deps,
      params.windowId,
      {
        title: t('program.title'),
        message: t(MESSAGES[params.use], { name: visible(params.name) }),
        detail: detail(params),
        buttons: [t('program.run'), t('program.cancel')],
      },
      signal,
    );
}
