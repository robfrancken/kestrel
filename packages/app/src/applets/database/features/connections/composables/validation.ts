import {
  ENV_NAME_PATTERN,
  PRE_CONNECT_LIMITS,
  SECRET_NAME_PATTERN,
  type DriverInfo,
  type PreConnectCommand,
} from '@suite/contracts';
import { startupProblems } from '@suite/sql-tools';

import { dialectOf } from '#app/shared/dialect';
import { fieldsBySignIn } from '../cloud/rules';
import { envRowsOf, fieldValue, type EnvRow, type FormDraft } from '../stores/draft';

// Inline validation (WP 1.11 scope item 2): required fields and ranges. Errors are i18n keys by field:
// 'name', a driver field key ('host', 'options.charset'), 'ssh.<hop>.host' or 'ssh.<hop>.port'; database 1.x §7
// adds 'startupSql' (the section lists the problems itself) and 'preConnect.command', 'preConnect.timeoutSeconds',
// 'preConnect.cwd' and 'preConnect.env.<row>', the save-time rules the core applies (§7.4 row 7, amendment 2).

export type ValidationErrors = Record<string, string>;

const validPort = (port: number): boolean => Number.isInteger(port) && port >= 1 && port <= 65535;
const blank = (value: string | number | null | undefined): boolean =>
  value === null || value === undefined || String(value).trim() === '';

/** POSIX `/…`, or a Windows drive path (`C:\…`, `C:/…`). */
const ABSOLUTE = /^(\/|[A-Za-z]:[\\/])/;
/** Windows batch files need cmd.exe, which 1.x never runs (amendment 2); Windows ignores trailing dots and spaces. */
const BATCH_FILE = /\.(cmd|bat)[. ]*$/i;

function commandError(command: string): string | null {
  if (command.trim() === '') return 'connections.validation.required';
  if (BATCH_FILE.test(command)) return 'connections.validation.batchFile';
  // A bare name is looked up on the search path; anything with a separator must be a full path.
  if (/[\\/]/.test(command) && !ABSOLUTE.test(command)) return 'connections.validation.programPath';
  return null;
}

function envErrors(rows: readonly EnvRow[]): ValidationErrors {
  const errors: ValidationErrors = {};
  rows.forEach((row, index) => {
    const key = `preConnect.env.${index}`;
    if (row.name === '') {
      if (row.value !== '') errors[key] = 'connections.validation.required';
    } else if (!ENV_NAME_PATTERN.test(row.name) || row.name === '__proto__')
      errors[key] = 'connections.validation.envName';
    // The connection's own SUITE_DB_* values win over a variable of that name, in any case.
    else if (/^SUITE_DB_/i.test(row.name)) errors[key] = 'connections.validation.envReserved';
    else if (SECRET_NAME_PATTERN.test(row.name)) errors[key] = 'connections.validation.envSecret';
    else if (rows.slice(0, index).some((other) => other.name === row.name))
      errors[key] = 'connections.validation.envDuplicate';
  });
  return errors;
}

function preConnectErrors(command: PreConnectCommand, rows: readonly EnvRow[]): ValidationErrors {
  const errors: ValidationErrors = envErrors(rows);
  const problem = commandError(command.command);
  if (problem) errors['preConnect.command'] = problem;
  const timeout = command.timeoutSeconds;
  if (
    !Number.isInteger(timeout) ||
    timeout < PRE_CONNECT_LIMITS.timeoutMin ||
    timeout > PRE_CONNECT_LIMITS.timeoutMax
  )
    errors['preConnect.timeoutSeconds'] = 'connections.validation.timeout';
  if (command.cwd !== null && !ABSOLUTE.test(command.cwd))
    errors['preConnect.cwd'] = 'connections.validation.folder';
  return errors;
}

/** `envRows`: the variables as the form shows them (stores/draft.ts), blank and repeated names included. */
export function validateDraft(
  draft: FormDraft,
  driver: DriverInfo,
  envRows: readonly EnvRow[] = envRowsOf(draft.preConnect),
): ValidationErrors {
  const errors: ValidationErrors = {};
  if (draft.name.trim() === '') errors['name'] = 'connections.validation.required';
  // B10: a sign-in fills some fields itself (Cloud SQL's host and port, Redshift's user), and the form hides them.
  const bySignIn = fieldsBySignIn(draft.auth);
  for (const field of driver.fields) {
    if (field.key === 'password' || bySignIn.has(field.key)) continue;
    const value = fieldValue(draft, field.key);
    if (blank(value)) {
      if (field.required) errors[field.key] = 'connections.validation.required';
    } else if (field.key === 'port') {
      if (!validPort(Number(value))) errors[field.key] = 'connections.validation.port';
    } else if (field.kind === 'number' && !Number.isFinite(Number(value))) {
      errors[field.key] = 'connections.validation.number';
    }
  }
  for (const [index, hop] of (draft.ssh?.hops ?? []).entries()) {
    if (blank(hop.host) && blank(hop.alias)) errors[`ssh.${index}.host`] = 'connections.validation.hopHost';
    if (hop.port !== null && !validPort(hop.port))
      errors[`ssh.${index}.port`] = 'connections.validation.port';
  }
  // The core refuses what the startup rule refuses (§7.3), so Save waits until the section's problems are fixed.
  const sql = draft.startupSql ?? '';
  if (sql.trim() !== '' && startupProblems(sql, dialectOf(draft.engine)).length > 0)
    errors['startupSql'] = 'connections.validation.startupSql';
  if (draft.preConnect) Object.assign(errors, preConnectErrors(draft.preConnect, envRows));
  return errors;
}

const PRE_CONNECT_FIELDS: Record<string, string> = {
  'connections.form.preConnect.command': 'preConnect.command',
  'connections.form.preConnect.timeout': 'preConnect.timeoutSeconds',
  'connections.form.preConnect.cwd': 'preConnect.cwd',
};

/**
 * The validation key of the form control with this test id, or null. The form shows a field's error only once the
 * user has typed in it or left it, so a new form doesn't open covered in "Required." messages.
 */
export function fieldKeyOf(testId: string | undefined): string | null {
  if (!testId) return null;
  if (testId === 'connections.form.name') return 'name';
  if (testId.startsWith('connections.form.field.')) return testId.slice('connections.form.field.'.length);
  const hop = /^connections\.form\.ssh\.(\d+)\.(host|alias|port)$/.exec(testId);
  if (hop) return `ssh.${hop[1]}.${hop[2] === 'port' ? 'port' : 'host'}`;
  const field = PRE_CONNECT_FIELDS[testId];
  if (field) return field;
  const env = /^connections\.form\.preConnect\.env\.(\d+)\.(name|value)$/.exec(testId);
  if (env) return `preConnect.env.${env[1]}`;
  return null;
}
