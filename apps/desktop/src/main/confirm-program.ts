import type { MainMethods } from '@suite/contracts';

import { confirmInBox, type ConfirmerDeps } from './confirm-command';
import { quoted, visible } from './dialog-text';
import { t, type StringKey } from './strings';

// ROB-121: the native "Run a program?" box that approves a configured program (a transfer tool, the PHP binary, the
// editor command) before its first run, and again when it changes (`main.confirmProgram`). Only the core can ask, as
// for the pre-connect command (confirm-command.ts): it names the program by its quoted, escaped path and says what it
// runs as. Cancel is the default; only Run approves. A deploy recipe (review of #147) is a list of command lines that
// will run on a Server: the box names the Project environment and the Server, and lists every line, quoted. Since the
// review of #154 it also shows what the server fetches (the code it fetches runs too) and the URL it checks. A branch
// recipe (siteCommand, local sites design D8) lists its lines and the Project folder whose branch checkouts run them.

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
  deployRecipe: 'program.message.deployRecipe',
  siteCommand: 'program.message.siteCommand',
};

/**
 * The program, and the editor's command template when there is one, values quoted; a recipe's path, what it fetches
 * from, its health check and its lines.
 */
function detail(params: ProgramParams): string {
  const { recipe } = params;
  if (recipe !== undefined)
    return [
      [t('program.deployPath'), quoted(params.program)],
      ...(recipe.repository === null ? [] : [[t('program.fetchesFrom'), quoted(recipe.repository)]]),
      ...(recipe.healthCheckUrl === null ? [] : [[t('program.healthCheck'), quoted(recipe.healthCheckUrl)]]),
      ...(recipe.commands.length === 0 ? [] : [[t('program.commands'), ...recipe.commands.map(quoted)]]),
    ]
      .map((lines) => lines.join('\n'))
      .join('\n\n');
  // A branch recipe's program is the folder its lines run in, and its args are those lines.
  const site = params.use === 'siteCommand';
  const sections = [
    [t(site ? 'program.deployPath' : 'program.program'), quoted(params.program)],
    ...(params.args.length > 0
      ? [[t(site ? 'program.commands' : 'program.arguments'), ...params.args.map(quoted)]]
      : []),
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
        message: t(MESSAGES[params.use], {
          name: visible(params.name),
          project: visible(params.recipe?.project ?? ''),
          environment: visible(params.recipe?.environment ?? ''),
          server: visible(params.recipe?.server ?? ''),
        }),
        detail: detail(params),
        buttons: [t('program.run'), t('program.cancel')],
      },
      signal,
    );
}
