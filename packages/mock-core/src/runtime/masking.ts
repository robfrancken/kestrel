import {
  DatabaseProjectSectionSchema,
  type DatabaseMasking,
  type MaskingFunction,
  type SnapshotPlan,
} from '@suite/contracts';

import type { ShopColumn, ShopTable } from '../fixtures/shop';
import { connectionLinks, projectFileAt } from './projects';
import type { MockState } from './state';

// Masking in the mock (capture and snapshot design §13.1): which of a clone's columns are masked, and why. The twin of
// WP 13.19c's rules, on the mock's shop schema: the project file's `database.masking`, then names, then the secret
// names, which are always masked. Postgres network types don't occur in the fixture.

type Masked = SnapshotPlan['masking'][number];

/** §13.1 item 2: names as whole words of a column's name, and the function each gets. */
const NAMES: readonly (readonly [string, MaskingFunction])[] = [
  ['email', 'email'],
  ['phone', 'phone'],
  ['mobile', 'phone'],
  ['first_name', 'name'],
  ['last_name', 'name'],
  ['full_name', 'name'],
  ['address', 'text'],
  ['street', 'text'],
  ['postcode', 'text'],
  ['zip', 'text'],
  ['city', 'text'],
  ['birth', 'date'],
  ['dob', 'date'],
  ['ip_address', 'ip'],
  ['ip', 'ip'],
  ['iban', 'hash'],
  ['card', 'hash'],
  ['ssn', 'hash'],
  ['tax_id', 'hash'],
  ['passport', 'hash'],
];
const SECRETS = ['password', 'remember_token', 'api_token', 'token', 'secret'];
/** `name` alone is a person's name only on tables like these. */
const PEOPLE = /^(?:users?|customers?|people|persons?|contacts?|members?)$/i;

/** A rule by name, as an own property only: a column named `constructor` is not Object's. */
const own = <T>(record: Record<string, T> | undefined, key: string): T | undefined =>
  record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;

const words = (name: string): string[] => name.toLowerCase().split(/[^a-z0-9]+/);
const hasWords = (column: string, entry: string): boolean => {
  const have = words(column);
  const want = words(entry);
  return have.some((_, start) => want.every((word, n) => have[start + n] === word));
};

function bySecret(column: ShopColumn): Masked['fn'] | null {
  const name = column.name.toLowerCase();
  if (!SECRETS.some((secret) => hasWords(name, secret)) && !name.startsWith('two_factor_')) return null;
  return column.nullable === false ? 'text' : 'null';
}

function byName(table: string, column: string): MaskingFunction | null {
  if (PEOPLE.test(table) && column.toLowerCase() === 'name') return 'name';
  return NAMES.find(([entry]) => hasWords(column, entry))?.[1] ?? null;
}

/** The team's rules: the `database.masking` sections of the Projects the source connection is linked to. */
function teamRules(mock: MockState, connectionId: string): DatabaseMasking[] {
  return connectionLinks(mock, connectionId).flatMap((link) => {
    const record = mock.projectRecords.get(link.projectId);
    const file = record ? projectFileAt(mock, record.rootPath) : null;
    if (file?.state !== 'ok') return [];
    const section = DatabaseProjectSectionSchema.safeParse(file.file['database'] ?? {});
    return section.success && section.data.masking ? [section.data.masking] : [];
  });
}

/** The masking table of a clone of `tables`, and the text and JSON columns no rule names (§13.1). */
export function maskingFor(
  mock: MockState,
  connectionId: string,
  tables: readonly ShopTable[],
): Pick<SnapshotPlan, 'masking' | 'checkByHand'> {
  const rules = teamRules(mock, connectionId);
  const masking: Masked[] = [];
  const checkByHand: SnapshotPlan['checkByHand'] = [];
  for (const table of tables) {
    const masked: Masked[] = [];
    for (const column of table.columns) {
      const at = { table: table.name, column: column.name };
      const secret = bySecret(column);
      if (secret) {
        masked.push({ ...at, fn: secret, reason: 'secret' });
        continue;
      }
      const ruled = rules
        .map((r) => own(own(r.tables, table.name), column.name) ?? own(r.columns, column.name))
        .find((fn) => fn !== undefined);
      if (ruled !== undefined) {
        if (ruled !== 'keep') masked.push({ ...at, fn: ruled, reason: 'rule' });
        continue;
      }
      if (rules.some((r) => r.keep?.includes(`${table.name}.${column.name}`))) continue;
      const named = byName(table.name, column.name);
      if (named) masked.push({ ...at, fn: named, reason: 'name' });
    }
    masking.push(...masked);
    if (masked.length === 0) continue;
    for (const column of table.columns)
      if ((column.kind === 'text' || column.kind === 'json') && !masked.some((m) => m.column === column.name))
        checkByHand.push({ table: table.name, column: column.name });
  }
  return { masking, checkByHand };
}

/** A masked column's new value as SQL: shown in the plan, as the core's per-dialect builder would write it. */
export function maskExpression(fn: MaskingFunction, column: string, key: string): string {
  const seeded = `SHA2(CONCAT(@salt, ${key}), 256)`;
  switch (fn) {
    case 'email':
      return `CONCAT('user-', LEFT(${seeded}, 12), '@example.test')`;
    case 'name':
      return `CONCAT('Person ', LEFT(${seeded}, 8))`;
    case 'phone':
      return `CONCAT('+1 555 01', LPAD(CONV(LEFT(${seeded}, 2), 16, 10) % 100, 2, '0'))`;
    case 'hash':
      return `LEFT(SHA2(CONCAT(@salt, ${column}), 256), 16)`;
    case 'date':
      return `${column} + INTERVAL @shift DAY`;
    case 'ip':
      return `CONCAT('192.0.2.', CONV(LEFT(${seeded}, 2), 16, 10))`;
    case 'null':
      return 'NULL';
    case 'keep':
      return column;
    case 'text':
      return `'[masked]'`;
  }
}
