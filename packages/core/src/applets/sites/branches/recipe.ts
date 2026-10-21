import {
  BranchDatabaseModeSchema,
  isSecretKeyName,
  SiteArgvSchema,
  suiteError,
  type BranchDatabaseMode,
  type ProjectFile,
} from '@suite/contracts';
import { z } from 'zod';

import { shellQuote } from '#core/util/shell-quote';

// Local sites design §4.3 and D8: the project file's `sites.branch`, what a branch run takes from the recipe. The file
// is committed, so anyone who can change the repository wrote it: its commands run only after main's "Run a program?"
// box approved that exact list, and it is validated here before any of it is used. The rest of the `sites` section
// (php, docroot, processes, services) is WP 13.8's; keys this version doesn't know are kept and not read.

export interface BranchRecipe {
  database: BranchDatabaseMode | null;
  /** Argv lists; `{php}` and `{pm}` are filled when they run. */
  setup: string[][];
  build: string[][];
  env: Record<string, string>;
}

const MAX_COMMANDS = 20;
const MAX_ENV_KEYS = 64;

/** Keys the run writes itself: a recipe pointing a branch at another database could migrate the main one. */
const RUN_KEYS = new Set([
  'APP_URL',
  'DB_CONNECTION',
  'DB_DATABASE',
  'DB_URL',
  'DATABASE_URL',
  'SESSION_DOMAIN',
]);

/** `{php}`, `{pm}`, a program found on the site's PATH, or a relative path inside the checkout. */
const isProgram = (program: string): boolean =>
  program === '{php}' ||
  program === '{pm}' ||
  (/^[A-Za-z0-9_.][A-Za-z0-9_./+-]*$/.test(program) && !program.split('/').includes('..'));

const CommandSchema = SiteArgvSchema.refine((argv) => argv[0] !== undefined && isProgram(argv[0]), {
  message: 'A command starts with {php}, {pm}, a program name or a relative path inside the checkout',
});

const EnvSchema = z
  .record(
    z
      .string()
      .regex(/^[A-Z_][A-Z0-9_]*$/)
      .max(128)
      .refine((key) => !isSecretKeyName(key), { message: 'Secret values never go in the project file' })
      .refine((key) => !RUN_KEYS.has(key), { message: 'The branch run sets this key itself' }),
    z
      .string()
      .max(4096)
      .refine((value) => !/[\r\n\0]/.test(value), { message: 'A value is one line' }),
  )
  .refine((env) => Object.keys(env).length <= MAX_ENV_KEYS, { message: `At most ${MAX_ENV_KEYS} keys` });

const BranchSchema = z.looseObject({
  database: BranchDatabaseModeSchema.optional(),
  setup: z.array(CommandSchema).max(MAX_COMMANDS).optional(),
  build: z.array(CommandSchema).max(MAX_COMMANDS).optional(),
  env: EnvSchema.optional(),
});

/** The recipe in `file` (none without a `sites.branch`); INVALID_INPUT naming the key that is wrong. */
export function branchRecipe(file: ProjectFile | null): BranchRecipe {
  const section = file?.['sites'];
  const raw =
    typeof section === 'object' && section !== null ? (section as { branch?: unknown }).branch : undefined;
  const parsed = BranchSchema.optional().safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = ['sites', 'branch', ...(issue?.path ?? [])].join('.');
    throw suiteError(
      'INVALID_INPUT',
      `The project file's ${where} is not valid: ${issue?.message ?? 'invalid'}`,
    );
  }
  const branch = parsed.data;
  return {
    database: branch?.database ?? null,
    setup: branch?.setup ?? [],
    build: branch?.build ?? [],
    env: branch?.env ?? {},
  };
}

/** One argv as a POSIX command line, each token bare when plain and single-quoted otherwise: exact and unambiguous. */
export const commandLine = (argv: readonly string[]): string =>
  argv.map((token) => (/^[A-Za-z0-9_.:/@%+=,-]+$/.test(token) ? token : shellQuote(token))).join(' ');
