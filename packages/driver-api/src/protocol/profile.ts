import { DataTypeSpecSchema } from '@suite/contracts';
import { z } from 'zod';

import type { SqlDialect } from '../types';

// The declarative dialect profile (WP 5.1 §3.4.3, §3.5): how an external engine quotes names and writes literals,
// explains and types, so the core runs a Dialect's synchronous methods without the driver. The core quotes with the
// profile but the safety gate lexes with `sqlToolsDialect`, so the schema refuses quoting that lexer would read
// differently: a value or a name could otherwise close its quote early, and SQL be injected and misclassified.

const SQL_DIALECTS = [
  'postgres',
  'mysql',
  'mariadb',
  'sqlite',
  'generic',
  'duckdb',
  'sqlserver',
  'cockroachdb',
  'redshift',
] as const satisfies readonly SqlDialect[];

type IdentifierQuote = '"' | '`' | '[';

/**
 * How each `@suite/sql-tools` lexer reads quoted names and backslashes in strings. driver-api can't import sql-tools,
 * so this is a copy; a core test pins it to sql-tools' `tokenize`, dialect by dialect (lexer-pin.test.ts). A pair is
 * listed only when the lexer also reads a doubled close quote inside it as part of the name: sql-tools ends a `[…]`
 * name at its first `]`, so `[` isn't listed.
 */
export const LEXER_QUOTING: Readonly<
  Record<SqlDialect, { identifiers: readonly IdentifierQuote[]; backslashEscapes: boolean }>
> = {
  postgres: { identifiers: ['"'], backslashEscapes: false },
  mysql: { identifiers: ['`'], backslashEscapes: true },
  mariadb: { identifiers: ['`'], backslashEscapes: true },
  sqlite: { identifiers: ['"', '`'], backslashEscapes: false },
  generic: { identifiers: ['"', '`'], backslashEscapes: false },
  duckdb: { identifiers: ['"'], backslashEscapes: false },
  sqlserver: { identifiers: ['"', '`'], backslashEscapes: false },
  cockroachdb: { identifiers: ['"'], backslashEscapes: false },
  redshift: { identifiers: ['"'], backslashEscapes: true },
  clickhouse: { identifiers: ['"', '`'], backslashEscapes: true },
};

const CLOSES: Record<IdentifierQuote, string> = { '"': '"', '`': '`', '[': ']' };

/** A keyword or type name written before or around a literal: one word, optionally WITH or WITHOUT TIME ZONE. */
const WORDS = /^[A-Za-z][A-Za-z0-9_]{0,31}(?: (?:WITH|WITHOUT) TIME ZONE)?$/i;

/**
 * How one kind of tagged value is written (`v` is the value's text):
 * - `string`: as a string literal;
 * - `number`: bare, when `v` is a plain number (bigint and decimal only);
 * - `typed`: `<keyword> '<v>'`, e.g. DATE '2026-10-29';
 * - `cast`: `CAST('<v>' AS <type>)`;
 * - `hex`: `<prefix><hex digits><suffix>`, e.g. X'cafe' (bytes only, and bytes only so).
 */
export type LiteralRule =
  | { form: 'string' }
  | { form: 'number' }
  | { form: 'typed'; keyword: string }
  | { form: 'cast'; type: string }
  | { form: 'hex'; prefix: string; suffix: string };

/** The tagged kinds a literal rule exists for; `timestampTz` writes a timestamp with `tz: true` when it is given. */
export const LITERAL_KINDS = [
  'bigint',
  'decimal',
  'date',
  'time',
  'timestamp',
  'timestampTz',
  'interval',
  'json',
  'bytes',
  'other',
] as const;
export type LiteralKind = (typeof LITERAL_KINDS)[number];

/**
 * The hex literal forms a lexer reads the same way whatever hex digits follow (none included): `X'…'`, `x'…'`, `0x…`
 * and `'\x…'`. Counting quotes isn't enough (`'"'` then `"` balances but leaves a quoted name open), so only these.
 */
const HEX_FORMS: readonly (readonly [prefix: string, suffix: string])[] = [
  ["X'", "'"],
  ["x'", "'"],
  ['0x', ''],
  ["'\\x", "'"],
];

const isHexForm = (rule: { prefix: string; suffix: string }): boolean =>
  HEX_FORMS.some(([prefix, suffix]) => rule.prefix === prefix && rule.suffix === suffix);

const LiteralRuleSchema = z.discriminatedUnion('form', [
  z.object({ form: z.literal('string') }),
  z.object({ form: z.literal('number') }),
  z.object({ form: z.literal('typed'), keyword: z.string().regex(WORDS) }),
  z.object({ form: z.literal('cast'), type: z.string().regex(WORDS) }),
  z
    .object({ form: z.literal('hex'), prefix: z.string().max(4), suffix: z.string().max(4) })
    .refine(isHexForm, "A hex literal is written X'…', x'…', 0x… or '\\x…'"),
]);

const literalFits = (kind: LiteralKind, rule: LiteralRule): boolean =>
  kind === 'bytes'
    ? rule.form === 'hex'
    : rule.form !== 'hex' && (rule.form !== 'number' || kind === 'bigint' || kind === 'decimal');

/** The boolean pairs an engine writes: TRUE/FALSE, 1/0 or 't'/'f'. */
const BooleansSchema = z.union([
  z.object({ true: z.literal('TRUE'), false: z.literal('FALSE') }),
  z.object({ true: z.literal('1'), false: z.literal('0') }),
  z.object({ true: z.literal("'t'"), false: z.literal("'f'") }),
]);

/**
 * The plan of a statement, never a run of it: `query.run` with `options.explain` sends the prefix and the statement
 * without gating the prefix, so it must be EXPLAIN with plan-only options.
 */
const ExplainPrefixSchema = z
  .string()
  .max(64)
  .regex(/^[A-Za-z_ (),=]+$/)
  .regex(/^explain(?=$|[ (])/i, 'An explain prefix starts with EXPLAIN')
  .refine((prefix) => !/analy[sz]e/i.test(prefix), 'An explain prefix never runs the statement (no ANALYZE)');

export const DialectProfileSchema = z
  .object({
    sqlToolsDialect: z.enum(SQL_DIALECTS),
    formatterLanguage: z
      .string()
      .max(32)
      .regex(/^[a-z0-9]+$/),
    identifier: z.object({ open: z.enum(['"', '`', '[']), close: z.enum(['"', '`', ']']) }),
    string: z.object({ backslashEscapes: z.boolean(), nationalPrefix: z.literal('N').nullable() }),
    booleans: BooleansSchema,
    qualify: z.object({ database: z.boolean(), schema: z.boolean() }),
    literals: z.partialRecord(z.enum(LITERAL_KINDS), LiteralRuleSchema),
    explainPrefix: ExplainPrefixSchema.nullable(),
    typeCatalog: z.array(DataTypeSpecSchema).max(500),
    parameterStyle: z.enum(['dollarNumber', 'questionMark']).optional(),
  })
  .refine((p) => CLOSES[p.identifier.open] === p.identifier.close, {
    message: 'Quoted names close with the quote that opens them',
    path: ['identifier'],
  })
  .refine((p) => LEXER_QUOTING[p.sqlToolsDialect].identifiers.includes(p.identifier.open), {
    message: "The lexer doesn't read this quote as a quoted name",
    path: ['identifier'],
  })
  .refine((p) => LEXER_QUOTING[p.sqlToolsDialect].backslashEscapes === p.string.backslashEscapes, {
    message: 'The lexer reads backslashes in strings the other way',
    path: ['string', 'backslashEscapes'],
  })
  .refine(
    (p) =>
      Object.entries(p.literals).every(
        ([kind, rule]) => rule === undefined || literalFits(kind as LiteralKind, rule),
      ),
    {
      message: 'Bytes are written as hex, hex only for bytes, and bare numbers only for bigint and decimal',
      path: ['literals'],
    },
  );

export type DialectProfile = z.infer<typeof DialectProfileSchema>;
