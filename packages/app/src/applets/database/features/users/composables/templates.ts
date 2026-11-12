import type {
  PrincipalRef,
  PrivilegeGrant,
  SecurityCapabilities,
  SecurityOperation,
  SecurityTemplateSpec,
} from '@suite/contracts';

import { cellKey, principalKey, stage, type StagedChange } from './changes';
import type { SecretBox } from './secrets';

// Account templates (WP 5.11 plan §2.9, Task 7.1): the driver's presets ("Read-only app user", …), which create a
// login account and grant it what the preset lists, and its administrative bundles ("Backup admin", …), which grant to
// an account that exists. A template's grants land in the scope the user picks (the database, and on Postgres the
// schema), and are staged as the matrix stages them, one change per cell, so the matrix shows them as "Will be granted"
// and toggling one unstages it. Nothing runs until the changes are reviewed: the review shows every statement first.

export interface TemplateInput {
  scope: { database: string | null; schema: string | null };
  account: PrincipalRef;
  /** The new account's password in the tab's secret box, for a preset; null for none. */
  secretId: string | null;
}

type Level = SecurityTemplateSpec['grants'][number]['on'];

/** Where a template's grant on `on` lands in the chosen scope, as the matrix names that target. */
function targetIn(on: Level, scope: TemplateInput['scope']): PrivilegeGrant['object'] {
  switch (on) {
    case 'global':
      return { kind: 'global', name: null, pattern: null };
    case 'database':
      return { kind: 'database', name: scope.database, pattern: null };
    case 'schema':
      return { kind: 'schema', name: scope.schema, pattern: null, database: scope.database };
    case 'schemaObjects':
      return { kind: 'schema', name: scope.schema, pattern: '*', database: scope.database };
  }
}

/** What the template needs picked before it can be staged: the scope's parts, or null when nothing is missing. */
export function missingScope(
  template: SecurityTemplateSpec,
  scope: TemplateInput['scope'],
): 'database' | 'schema' | null {
  const levels = new Set(template.grants.map((grant) => grant.on));
  if ((levels.has('database') || levels.has('schema') || levels.has('schemaObjects')) && !scope.database)
    return 'database';
  if ((levels.has('schema') || levels.has('schemaObjects')) && !scope.schema) return 'schema';
  return null;
}

/**
 * A caveat the template's preview can't show, or null: Postgres 14 and older let PUBLIC create in the `public` schema
 * and run functions, so a read-only account made there can still do both until PUBLIC's grants are revoked (15 took
 * CREATE away from PUBLIC; EXECUTE stays). An unknown server version says nothing.
 */
export function templateWarning(
  template: SecurityTemplateSpec,
  server: { engine: string; serverVersionNumber: number | null } | null,
): 'publicCanCreate' | null {
  if (template.id !== 'readOnly' || server?.engine !== 'postgres') return null;
  const version = server.serverVersionNumber;
  return version !== null && version < 150000 ? 'publicCanCreate' : null;
}

/** The operations a template stages: the new account first (a preset), then one grant of everything it lists. */
export function templateOperations(
  template: SecurityTemplateSpec,
  input: TemplateInput,
  security: SecurityCapabilities | undefined,
): SecurityOperation[] {
  const { account, scope } = input;
  const listed = (on: Level, privilege: string): boolean =>
    security?.privileges.find((level) => level.on === on)?.privileges.includes(privilege) ?? false;
  const operations: SecurityOperation[] = [];
  if (template.createsUser)
    operations.push({
      kind: 'createPrincipal',
      principal: {
        ...account,
        kind: 'user',
        canLogin: true,
        attributes: {},
        ...(input.secretId === null ? {} : { password: '' }),
      },
    });
  const grants = template.grants.flatMap(({ on, privileges }) =>
    privileges
      .filter((privilege) => listed(on, privilege))
      .map((privilege) => ({
        principal: account,
        privilege,
        grantable: false,
        grantor: null,
        object: targetIn(on, scope),
      })),
  );
  if (grants.length > 0) operations.push({ kind: 'grant', grants });
  return operations;
}

/** `changes` with a template's operations staged: the new account as New user stages one, each grant as a cell. */
export function stageTemplate(
  changes: readonly StagedChange[],
  template: SecurityTemplateSpec,
  input: TemplateInput,
  security: SecurityCapabilities | undefined,
  box: SecretBox,
): StagedChange[] {
  const account = principalKey(input.account);
  let next = [...changes];
  for (const op of templateOperations(template, input, security)) {
    if (op.kind === 'createPrincipal')
      next = stage(
        next,
        { key: JSON.stringify(['create', account]), principals: [account], op, secretId: input.secretId },
        box,
      );
    else if (op.kind === 'grant')
      for (const grant of op.grants)
        next = stage(
          next,
          {
            key: cellKey(grant.principal, grant.object, grant.privilege),
            principals: [account],
            op: { kind: 'grant', grants: [grant] },
            secretId: null,
          },
          box,
        );
  }
  return next;
}
