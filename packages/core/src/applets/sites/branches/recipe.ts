import { SitesRecipeBranchSchema, suiteError, type BranchDatabaseMode, type ProjectFile } from '@suite/contracts';

import { shellQuote } from '#core/util/shell-quote';

// Local sites design §4.3 and D8: the project file's `sites.branch`, what a branch run takes from the recipe. The file
// is committed, so anyone who can change the repository wrote it: its commands run only after main's "Run a program?"
// box approved that exact list, and it is validated (with the contract's schema, SitesRecipeBranchSchema, 2.28.0)
// before any of it is used. The rest of the `sites` section (php, docroot, processes, services) is WP 13.8's; keys this
// version doesn't know are kept and not read.

export interface BranchRecipe {
  database: BranchDatabaseMode | null;
  /** Argv lists; `{php}` and `{pm}` are filled when they run. */
  setup: string[][];
  build: string[][];
  env: Record<string, string>;
}

/** The recipe in `file` (none without a `sites.branch`); INVALID_INPUT naming the key that is wrong. */
export function branchRecipe(file: ProjectFile | null): BranchRecipe {
  const section = file?.['sites'];
  const raw =
    typeof section === 'object' && section !== null ? (section as { branch?: unknown }).branch : undefined;
  const parsed = SitesRecipeBranchSchema.optional().safeParse(raw);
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
