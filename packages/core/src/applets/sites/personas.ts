import {
  PERSONA_LOGIN_OUTPUT_MAX,
  PERSONA_LOGIN_TIMEOUT_MS,
  PERSONA_PLACEHOLDER,
  suiteError,
  URL_MAX,
  type Persona,
  type PersonaLoginFailure,
  type SitesProjectSection,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { killProcessTree, spawnInGroup } from '#core/jobs/process-tree';
import type { PersonaLoginResolver, SitePersonasResolver } from '#core/runtimes';
import type { AppStore, SiteRecord } from '#core/store/types';
import { commandFor, type Command } from './argv';
import { commandPlan, type SiteContext } from './view';

// Review Phase 3 plan §3.6 (WP 14.16, RV18): a site's test personas. The project file's `sites.personas` lists them
// and commits a command that prints a one-time login URL for one; `review` asks for that URL through the shared
// registry (runtimes/site-targets.ts), never over RPC. The command is one of the recipe's lines, so it runs only behind
// the recipe's "Run a program?" approval and the ladder's `execute` rung, in the site's folder with its `.env`, for at
// most 30 s and 4 KiB of output. Its output is a credential: nothing of it is logged, kept or put in an error. Only its
// first line is used, and only when it is an http(s) URL on the site's own serving origin.

/** The section's personas as a renderer may see them: ids, labels and details, nothing the file adds beside them. */
export const personasOf = (section: SitesProjectSection | null): Persona[] =>
  (section?.personas?.list ?? []).map(({ id, label, detail }) => ({
    id,
    label,
    ...(detail === undefined ? {} : { detail }),
  }));

export const fillPersona = (argv: readonly string[], personaId: string): string[] =>
  argv.map((token) => token.replaceAll(PERSONA_PLACEHOLDER, personaId));

const FAILURES: Record<PersonaLoginFailure, string> = {
  exit: 'The login command failed',
  timeout: `The login command ran for more than ${PERSONA_LOGIN_TIMEOUT_MS / 1000} s`,
  tooLong: `The login command printed more than ${PERSONA_LOGIN_OUTPUT_MAX / 1024} KiB`,
  notUrl: "The login command's first line isn't an http or https URL",
  otherOrigin: "The login URL isn't on the site's own address",
};

/** Never with the command's output, which may hold the URL. */
const loginFailed = (failure: PersonaLoginFailure) =>
  suiteError('TOOL_FAILED', FAILURES[failure], {
    data: { reason: 'personaLogin', failure },
    hint: 'Run the login command in a terminal in the site’s folder to see why.',
  });

const cancelled = () => suiteError('CANCELLED', 'Signing in was cancelled');

/** Runs the login command: its stdout, at most `maxBytes`; stderr isn't read. The process tree dies on a limit. */
export function runLogin(
  command: Command,
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    signal: AbortSignal;
    timeoutMs?: number;
    maxBytes?: number;
  },
): Promise<string> {
  const { signal } = options;
  if (signal.aborted) return Promise.reject(cancelled());
  const maxBytes = options.maxBytes ?? PERSONA_LOGIN_OUTPUT_MAX;
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    let done = false;
    const settle = (end: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      end();
    };
    const fail = (failure: PersonaLoginFailure) => settle(() => reject(loginFailed(failure)));
    const child = spawnInGroup(command.command, command.args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsVerbatimArguments: command.verbatim,
    });
    const timer = setTimeout(() => {
      killProcessTree(child);
      fail('timeout');
    }, options.timeoutMs ?? PERSONA_LOGIN_TIMEOUT_MS);
    const abort = () => {
      killProcessTree(child);
      settle(() => reject(cancelled()));
    };
    signal.addEventListener('abort', abort, { once: true });
    child.stdout?.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes <= maxBytes) chunks.push(chunk);
      else {
        killProcessTree(child);
        fail('tooLong');
      }
    });
    child.once('error', () => fail('exit'));
    child.once('close', (code) =>
      code === 0 ? settle(() => resolve(Buffer.concat(chunks).toString('utf8'))) : fail('exit'),
    );
  });
}

/** The output's first line, when it is an http(s) URL with no user name or password on `origin`. */
export function loginUrlFrom(output: string, origin: string): string {
  const first = (output.split(/\r?\n/, 1)[0] ?? '').trim();
  const url = first.length <= URL_MAX ? URL.parse(first) : null;
  if (
    url === null ||
    !['http:', 'https:'].includes(url.protocol) ||
    url.username !== '' ||
    url.password !== ''
  )
    throw loginFailed('notUrl');
  if (url.origin !== origin) throw loginFailed('otherOrigin');
  return url.href;
}

export interface PersonaDeps {
  store: { sites: Pick<AppStore['sites'], 'get'> };
  context(record: SiteRecord): Promise<SiteContext>;
  /** Where the site serves now, as its view shows it; null when it doesn't. */
  servingUrl(record: SiteRecord): Promise<string | null>;
  /** The ladder's `execute` rung and the recipe's box, for the site's whole list (its login line among it). */
  approve(context: SiteContext, persona: Persona, origin: OriginPort, signal: AbortSignal): Promise<void>;
  run: typeof runLogin;
  platform: NodeJS.Platform;
}

/** What `sites` registers for `review`: the personas a site lists, and a persona's login URL. */
export function personaResolvers(deps: PersonaDeps): {
  personas: SitePersonasResolver;
  login: PersonaLoginResolver;
} {
  return {
    personas: async (siteId) => {
      const record = deps.store.sites.get(siteId);
      return record === null ? null : personasOf((await deps.context(record)).recipe.read.section);
    },
    login: async ({ siteId, personaId, origin, signal }) => {
      const record = deps.store.sites.get(siteId);
      if (record === null) return null;
      const context = await deps.context(record);
      const section = context.recipe.read.section;
      const persona = personasOf(section).find((candidate) => candidate.id === personaId);
      if (persona === undefined || !section?.personas)
        throw suiteError('INVALID_INPUT', `${record.name} lists no persona ${personaId}`, {
          data: { reason: 'noPersona' },
        });
      const serving = await deps.servingUrl(record);
      if (serving === null)
        throw suiteError('INVALID_INPUT', `${record.name} isn't serving`, { data: { reason: 'noTarget' } });
      await deps.approve(context, persona, origin, signal);
      const plan = commandPlan(context, fillPersona(section.personas.login, persona.id), deps.platform, true);
      const [program = '', ...args] = plan.argv;
      const output = await deps.run(commandFor(program, args, deps.platform), {
        cwd: record.rootPath,
        env: plan.baseEnv,
        signal,
      });
      return loginUrlFrom(output, new URL(serving).origin);
    },
  };
}
