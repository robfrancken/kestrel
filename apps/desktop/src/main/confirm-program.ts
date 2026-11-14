import type { MainMethods } from '@suite/contracts';

import { confirmInBox, type ConfirmerDeps } from './confirm-command';
import { quoted, visible } from './dialog-text';
import { t, type StringKey } from './strings';

// ROB-121: the native "Run a program?" box that approves a configured program (a transfer tool, the PHP binary, the
// editor command) before its first run, and again when it changes (`main.confirmProgram`). Only the core can ask, as
// for the pre-connect command (confirm-command.ts): it names the program by its quoted, escaped path and says what it
// runs as. Cancel is the default; only Run approves. A deploy recipe (review of #147) is a list of command lines that
// will run on a Server: the box names the Project environment and the Server, and lists every line, quoted. Since the
// review of #154 it also shows what the server fetches (the code it fetches runs too) and the URL it checks. Deploy
// Phase 2 plan §5.2: the local folder an upload recipe archives, and the worker and cron lines the Server page
// installs, which run on the Server too. Deploy Phase 4 plan §3.1.1 (review of #404): the smoke checks, each by its
// name and kind, then its SQL or code line by line, so a check that runs code on the Server is never approved unseen,
// and (2.38.0) whether the environment runs them after each deploy.
// A branch recipe (siteCommand, local sites design D8) lists its lines and the Project folder whose branch checkouts
// run them; a site's own recipe (siteRecipe, 2.37.0) its lines and the site's folder.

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
  awsCli: 'program.message.awsCli',
  kubectl: 'program.message.kubectl',
  azCli: 'program.message.azCli',
  cloudSqlProxy: 'program.message.cloudSqlProxy',
  deployRecipe: 'program.message.deployRecipe',
  siteCommand: 'program.message.siteCommand',
  siteRecipe: 'program.message.siteRecipe',
};

type Process = NonNullable<NonNullable<ProgramParams['recipe']>['processes']>[number];
type SmokeCheck = NonNullable<NonNullable<ProgramParams['recipe']>['smoke']>[number];

const SMOKE_KINDS: Record<SmokeCheck['kind'], StringKey> = {
  sql: 'program.smokeCheck.sql',
  code: 'program.smokeCheck.code',
};

/** A titled section of lines, or nothing when there are none. */
const section = (title: StringKey, lines: string[]): string[][] =>
  lines.length === 0 ? [] : [[t(title), ...lines]];

/** A worker as `name: "command"`, a cron line as `name "schedule": "command"`. */
const processLine = (process: Process): string =>
  process.schedule === null
    ? `${visible(process.name)}: ${quoted(process.command)}`
    : `${visible(process.name)} ${quoted(process.schedule)}: ${quoted(process.command)}`;

/** A smoke check as `name (kind):`, then each line of what it runs, indented. */
const smokeLines = (check: SmokeCheck): string[] => [
  t(SMOKE_KINDS[check.kind], { name: visible(check.name) }),
  ...check.text.split('\n').map((line) => `  ${visible(line)}`),
];

/**
 * The program, and the editor's command template when there is one, values quoted; a recipe's path, what it uploads
 * or fetches from, its health check, its lines, the processes it keeps running or runs on a schedule, and its smoke
 * checks.
 */
function detail(params: ProgramParams): string {
  const { recipe } = params;
  if (recipe !== undefined) {
    const processes = recipe.processes ?? [];
    const uploadFrom = recipe.uploadFrom ?? null;
    return [
      [t('program.deployPath'), quoted(params.program)],
      ...section('program.uploadsFrom', uploadFrom === null ? [] : [quoted(uploadFrom)]),
      ...section('program.fetchesFrom', recipe.repository === null ? [] : [quoted(recipe.repository)]),
      ...section(
        'program.healthCheck',
        recipe.healthCheckUrl === null ? [] : [quoted(recipe.healthCheckUrl)],
      ),
      ...section('program.commands', recipe.commands.map(quoted)),
      ...section('program.keepsRunning', processes.filter((p) => p.kind === 'worker').map(processLine)),
      ...section('program.onSchedule', processes.filter((p) => p.kind === 'cron').map(processLine)),
      ...section('program.smokeChecks', [
        ...(recipe.smokeAfterDeploy === true ? [t('program.smokeAfterDeploy')] : []),
        ...(recipe.smoke ?? []).flatMap(smokeLines),
      ]),
    ]
      .map((lines) => lines.join('\n'))
      .join('\n\n');
  }
  // A branch recipe's or a site's own recipe's program is the folder its lines run in, and its args are those lines.
  const site = params.use === 'siteCommand' || params.use === 'siteRecipe';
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
