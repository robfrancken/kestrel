import type { EnvironmentTag, SafeModeLevel, SafetyOrigin } from '@suite/contracts';

// The SQL safety gate's decisions before F3 added team floors (F3 Review Focus 3), generated from the gate at 9f8d290
// and kept as data: with no team floor the gate must reproduce every one. Default settings
// (safety.typedConfirmationForProduction on); each connection has its level set explicitly. Never regenerate it from
// the current gate.

/** The statement mixes, as SQL the generic dialect splits and classifies. */
export const MIXES = {
  empty: '',
  read: 'SELECT 1',
  write: 'UPDATE t SET a = 1 WHERE id = 1',
  deleteAll: 'DELETE FROM t',
  drop: 'DROP TABLE t',
  modifyingCte: 'WITH d AS (DELETE FROM t WHERE id = 1 RETURNING *) SELECT * FROM d',
  unknown: 'FROBNICATE t',
  mixed: 'SELECT 1; UPDATE t SET a = 1 WHERE id = 1; DROP TABLE t',
} as const;

export type Mix = keyof typeof MIXES;

export const MIX_ORDER = Object.keys(MIXES) as Mix[];

/**
 * Origins added after the snapshot was taken. They have no pre-F3 decisions to reproduce; each one's own work package
 * tests it (`startup`: WP 10.5, which the spec says is allowed or rejected at every level and never confirmed).
 * `admin` (WP 4.1) came later too, but it decides exactly as `structure` does, so the snapshot lists it with
 * structure's letters. `mcp` (WP 5.18) never confirms and has its own tests in rules.test.ts and floors.test.ts.
 * `ai` (WP 5.17) asks for every write at every level and has its own tests in rules.test.ts and gate.test.ts.
 */
export const ORIGINS_AFTER_SNAPSHOT = ['startup', 'mcp', 'ai'] as const satisfies readonly SafetyOrigin[];

/** The origins the snapshot covers. */
export type SnapshotOrigin = Exclude<SafetyOrigin, (typeof ORIGINS_AFTER_SNAPSHOT)[number]>;

/**
 * environment → level → origin → one letter per mix, in MIX_ORDER: a allow, c confirm, t confirm with the typed
 * connection name, r READ_ONLY_VIOLATION.
 */
export const DECISIONS: Record<EnvironmentTag, Record<SafeModeLevel, Record<SnapshotOrigin, string>>> = {
  local: {
    off: {
      editor: 'aaaaaaaa',
      grid: 'aaaaaaaa',
      structure: 'aaaaaaaa',
      import: 'aaaaaaaa',
      sqlFile: 'aaaaaaaa',
      restore: 'aaaaaaaa',
      app: 'aarrrrrr',
      admin: 'aaaaaaaa',
    },
    confirmDestructive: {
      editor: 'aaacccac',
      grid: 'aaacccac',
      structure: 'aaacccac',
      import: 'aaacccac',
      sqlFile: 'aaacccac',
      restore: 'aaacccac',
      app: 'aarrrrrr',
      admin: 'aaacccac',
    },
    confirmWrites: {
      editor: 'aacccccc',
      grid: 'aacccccc',
      structure: 'aacccccc',
      import: 'aacccccc',
      sqlFile: 'aacccccc',
      restore: 'aacccccc',
      app: 'aarrrrrr',
      admin: 'aacccccc',
    },
    confirmAll: {
      editor: 'accccccc',
      grid: 'aacccccc',
      structure: 'aacccccc',
      import: 'aacccccc',
      sqlFile: 'accccccc',
      restore: 'aacccccc',
      app: 'aarrrrrr',
      admin: 'aacccccc',
    },
    readOnly: {
      editor: 'aarrrrrr',
      grid: 'aarrrrrr',
      structure: 'aarrrrrr',
      import: 'aarrrrrr',
      sqlFile: 'aarrrrrr',
      restore: 'aarrrrrr',
      app: 'aarrrrrr',
      admin: 'aarrrrrr',
    },
  },
  development: {
    off: {
      editor: 'aaaaaaaa',
      grid: 'aaaaaaaa',
      structure: 'aaaaaaaa',
      import: 'aaaaaaaa',
      sqlFile: 'aaaaaaaa',
      restore: 'aaaaaaaa',
      app: 'aarrrrrr',
      admin: 'aaaaaaaa',
    },
    confirmDestructive: {
      editor: 'aaacccac',
      grid: 'aaacccac',
      structure: 'aaacccac',
      import: 'aaacccac',
      sqlFile: 'aaacccac',
      restore: 'aaacccac',
      app: 'aarrrrrr',
      admin: 'aaacccac',
    },
    confirmWrites: {
      editor: 'aacccccc',
      grid: 'aacccccc',
      structure: 'aacccccc',
      import: 'aacccccc',
      sqlFile: 'aacccccc',
      restore: 'aacccccc',
      app: 'aarrrrrr',
      admin: 'aacccccc',
    },
    confirmAll: {
      editor: 'accccccc',
      grid: 'aacccccc',
      structure: 'aacccccc',
      import: 'aacccccc',
      sqlFile: 'accccccc',
      restore: 'aacccccc',
      app: 'aarrrrrr',
      admin: 'aacccccc',
    },
    readOnly: {
      editor: 'aarrrrrr',
      grid: 'aarrrrrr',
      structure: 'aarrrrrr',
      import: 'aarrrrrr',
      sqlFile: 'aarrrrrr',
      restore: 'aarrrrrr',
      app: 'aarrrrrr',
      admin: 'aarrrrrr',
    },
  },
  testing: {
    off: {
      editor: 'aaaaaaaa',
      grid: 'aaaaaaaa',
      structure: 'aaaaaaaa',
      import: 'aaaaaaaa',
      sqlFile: 'aaaaaaaa',
      restore: 'aaaaaaaa',
      app: 'aarrrrrr',
      admin: 'aaaaaaaa',
    },
    confirmDestructive: {
      editor: 'aaacccac',
      grid: 'aaacccac',
      structure: 'aaacccac',
      import: 'aaacccac',
      sqlFile: 'aaacccac',
      restore: 'aaacccac',
      app: 'aarrrrrr',
      admin: 'aaacccac',
    },
    confirmWrites: {
      editor: 'aacccccc',
      grid: 'aacccccc',
      structure: 'aacccccc',
      import: 'aacccccc',
      sqlFile: 'aacccccc',
      restore: 'aacccccc',
      app: 'aarrrrrr',
      admin: 'aacccccc',
    },
    confirmAll: {
      editor: 'accccccc',
      grid: 'aacccccc',
      structure: 'aacccccc',
      import: 'aacccccc',
      sqlFile: 'accccccc',
      restore: 'aacccccc',
      app: 'aarrrrrr',
      admin: 'aacccccc',
    },
    readOnly: {
      editor: 'aarrrrrr',
      grid: 'aarrrrrr',
      structure: 'aarrrrrr',
      import: 'aarrrrrr',
      sqlFile: 'aarrrrrr',
      restore: 'aarrrrrr',
      app: 'aarrrrrr',
      admin: 'aarrrrrr',
    },
  },
  staging: {
    off: {
      editor: 'aaaaaaaa',
      grid: 'aaaaaaaa',
      structure: 'aaaaaaaa',
      import: 'aaaaaaaa',
      sqlFile: 'aaaaaaaa',
      restore: 'aaaaaaaa',
      app: 'aarrrrrr',
      admin: 'aaaaaaaa',
    },
    confirmDestructive: {
      editor: 'aaacccac',
      grid: 'aaacccac',
      structure: 'aaacccac',
      import: 'aaacccac',
      sqlFile: 'aaacccac',
      restore: 'aaacccac',
      app: 'aarrrrrr',
      admin: 'aaacccac',
    },
    confirmWrites: {
      editor: 'aacccccc',
      grid: 'aacccccc',
      structure: 'aacccccc',
      import: 'aacccccc',
      sqlFile: 'aacccccc',
      restore: 'aacccccc',
      app: 'aarrrrrr',
      admin: 'aacccccc',
    },
    confirmAll: {
      editor: 'accccccc',
      grid: 'aacccccc',
      structure: 'aacccccc',
      import: 'aacccccc',
      sqlFile: 'accccccc',
      restore: 'aacccccc',
      app: 'aarrrrrr',
      admin: 'aacccccc',
    },
    readOnly: {
      editor: 'aarrrrrr',
      grid: 'aarrrrrr',
      structure: 'aarrrrrr',
      import: 'aarrrrrr',
      sqlFile: 'aarrrrrr',
      restore: 'aarrrrrr',
      app: 'aarrrrrr',
      admin: 'aarrrrrr',
    },
  },
  production: {
    off: {
      editor: 'aaaaaaaa',
      grid: 'aaaaaaaa',
      structure: 'aaaaaaaa',
      import: 'aaaaaaaa',
      sqlFile: 'aaaaaaaa',
      restore: 'aaaaaaaa',
      app: 'aarrrrrr',
      admin: 'aaaaaaaa',
    },
    confirmDestructive: {
      editor: 'aaatttat',
      grid: 'aaatttat',
      structure: 'aaatttat',
      import: 'aaatttat',
      sqlFile: 'aaatttat',
      restore: 'aaatttat',
      app: 'aarrrrrr',
      admin: 'aaatttat',
    },
    confirmWrites: {
      editor: 'aactttct',
      grid: 'aactttct',
      structure: 'aactttct',
      import: 'aactttct',
      sqlFile: 'aactttct',
      restore: 'aactttct',
      app: 'aarrrrrr',
      admin: 'aactttct',
    },
    confirmAll: {
      editor: 'acctttct',
      grid: 'aactttct',
      structure: 'aactttct',
      import: 'aactttct',
      sqlFile: 'acctttct',
      restore: 'aactttct',
      app: 'aarrrrrr',
      admin: 'aactttct',
    },
    readOnly: {
      editor: 'aarrrrrr',
      grid: 'aarrrrrr',
      structure: 'aarrrrrr',
      import: 'aarrrrrr',
      sqlFile: 'aarrrrrr',
      restore: 'aarrrrrr',
      app: 'aarrrrrr',
      admin: 'aarrrrrr',
    },
  },
};
