import {
  suiteError,
  type EditValue,
  type EngineId,
  type ObjectRef,
  type TaggedValue,
} from '@suite/contracts';
import type { Dialect, StructureStatements } from '@suite/driver-api';
import type { DialectProfile, LiteralKind } from '@suite/driver-api/protocol';
import { classify, countStatements } from '@suite/sql-tools';

import { cutUtf8 } from '#core/util/utf8';
import {
  BUILT_STATEMENT_MAX_BYTES,
  NOTICE_MAX_BYTES,
  STRUCTURE_STATEMENTS_MAX,
  STRUCTURE_WARNINGS_MAX,
} from '../limits';

// An external engine's dialect (WP 5.1 §3.4.3, §3.5): the synchronous methods come from its declarative profile, so
// quoting, literals and explain run in the core and never in the driver; the four builders are answered by the
// driver, and the core checks each answer before it is used. A built string holds exactly one statement as the
// engine's lexer reads it, `select` and `count` are reads, each `rowChanges` statement is a write, and the output is
// capped. The gate then classifies them again, as for every driver.

/** The four builders, answered by the driver for one engine and server. */
export type RemoteBuilders = Pick<Dialect, 'select' | 'count' | 'rowChanges' | 'structure'>;

const BARE_NUMBER = /^-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?$/;

const noLiteral = (what: string) =>
  suiteError('INVALID_INPUT', `This engine has no way to write ${what} as a literal`);

/** The engine's own SQL, built by a driver, refused when it isn't what was asked for. */
const refused = (message: string) => suiteError('INTERNAL', `The driver built SQL that ${message}`);

export function createProfileDialect(
  engine: EngineId,
  profile: DialectProfile,
  remote: RemoteBuilders,
  /** The driver's redaction: its structure warnings are text it wrote. */
  redact: (text: string) => string,
  /** Whether a text holds a secret the driver's sessions hold that `sent` doesn't (review of #480, #493 M2). */
  holdsSecret: (text: string, sent: string) => boolean = () => false,
): Dialect {
  const { open, close } = profile.identifier;
  const quote = (name: string): string => `${open}${name.replaceAll(close, close + close)}${close}`;
  const string = (text: string): string => {
    let escaped = text.replaceAll("'", "''");
    if (profile.string.backslashEscapes) escaped = escaped.replaceAll('\\', '\\\\');
    return `${profile.string.nationalPrefix ?? ''}'${escaped}'`;
  };
  const hexOf = (base64: string): string => Buffer.from(base64, 'base64').toString('hex');

  function tagged(value: TaggedValue): string {
    if (value.$t === 'binary' || value.$t === 'large')
      throw suiteError('INVALID_INPUT', 'A preview value cannot be written back; load the full value first');
    if (value.$t === 'array') throw noLiteral('an array');
    const kind: LiteralKind = value.$t === 'timestamp' && value.tz ? 'timestampTz' : value.$t;
    const rule = profile.literals[kind] ?? (kind === 'timestampTz' ? profile.literals.timestamp : undefined);
    if (!rule) throw noLiteral(`a ${value.$t}`);
    if (value.$t === 'bytes') {
      if (rule.form !== 'hex') throw noLiteral('bytes');
      return `${rule.prefix}${hexOf(value.base64)}${rule.suffix}`;
    }
    switch (rule.form) {
      case 'string':
        return string(value.v);
      case 'number':
        if (!BARE_NUMBER.test(value.v)) throw suiteError('INVALID_INPUT', `${value.v} isn’t a number`);
        return value.v;
      case 'typed':
        return `${rule.keyword} ${string(value.v)}`;
      case 'cast':
        return `CAST(${string(value.v)} AS ${rule.type})`;
      case 'hex':
        throw noLiteral(`a ${value.$t}`);
    }
  }

  function literal(value: EditValue): string {
    if (value === null) return 'NULL';
    if (typeof value === 'boolean') return value ? profile.booleans.true : profile.booleans.false;
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) throw suiteError('INVALID_INPUT', `Cannot write ${value} as a literal`);
      return String(value);
    }
    if (typeof value === 'string') return string(value);
    if ('$default' in value) return 'DEFAULT';
    return tagged(value);
  }

  const qualify = (ref: ObjectRef): string => {
    if (ref.kind === 'database' || ref.kind === 'schema') return quote(ref.name);
    const parts = [
      profile.qualify.database ? ref.database : null,
      profile.qualify.schema ? ref.schema : null,
      ref.name,
    ];
    return parts
      .filter((part): part is string => part !== null)
      .map(quote)
      .join('.');
  };

  const dialect = profile.sqlToolsDialect;
  /**
   * One statement as the lexer reads it, of `kind` when given, within the size cap, and holding no secret the request
   * (`sent`, as the core serialized it) didn't hold already.
   */
  const checked = (sql: string, kind: 'read' | 'write' | null, sent: string): string => {
    if (Buffer.byteLength(sql) > BUILT_STATEMENT_MAX_BYTES) throw refused('is too long');
    if (holdsSecret(sql, sent)) throw refused('holds a password or key a session was given');
    if (countStatements(sql, dialect) !== 1) throw refused('holds more than one statement');
    if (kind !== null && classify(sql, dialect).kind !== kind)
      throw refused(
        kind === 'read' ? 'should read, and doesn’t only read' : 'should change rows, and doesn’t',
      );
    return sql;
  };

  return {
    engine,
    sqlToolsDialect: dialect,
    formatterLanguage: profile.formatterLanguage,
    quoteIdentifier: quote,
    qualify,
    literal: (value) => literal(value),
    select: async (q) => checked(await remote.select(q), 'read', JSON.stringify(q)),
    count: async (q) => checked(await remote.count(q), 'read', JSON.stringify(q)),
    async rowChanges(input) {
      const statements = await remote.rowChanges(input);
      if (statements.length > 4 * input.changes.length + 2) throw refused('holds too many statements');
      const sent = JSON.stringify(input);
      return statements.map((sql) => checked(sql, 'write', sent));
    },
    async structure(op, current): Promise<StructureStatements> {
      const built = await remote.structure(op, current);
      const sent = JSON.stringify([op, current]);
      if (built.statements.length > STRUCTURE_STATEMENTS_MAX) throw refused('holds too many statements');
      return {
        statements: built.statements.map((sql) => checked(sql, null, sent)),
        // Text the driver wrote, shown in the structure preview: redacted and cut as notices are (review of #480).
        warnings: built.warnings
          .slice(0, STRUCTURE_WARNINGS_MAX)
          .map((warning) => cutUtf8(redact(warning), NOTICE_MAX_BYTES)),
        transactional: built.transactional,
      };
    },
    explain: (sql) => {
      if (profile.explainPrefix === null)
        throw suiteError('UNSUPPORTED', 'This engine can’t explain a statement');
      return `${profile.explainPrefix} ${sql}`;
    },
    typeCatalog: () => structuredClone(profile.typeCatalog),
    ...(profile.parameterStyle === undefined ? {} : { parameterStyle: profile.parameterStyle }),
  };
}
