import type { DriverInfo } from '@suite/contracts';

import { fieldValue, type FormDraft } from '../stores/draft';

// Inline validation (WP 1.11 scope item 2): required fields and ranges. Errors are i18n keys by field:
// 'name', a driver field key ('host', 'options.charset'), 'ssh.<hop>.host' or 'ssh.<hop>.port'.

export type ValidationErrors = Record<string, string>;

const validPort = (port: number): boolean => Number.isInteger(port) && port >= 1 && port <= 65535;
const blank = (value: string | number | null | undefined): boolean =>
  value === null || value === undefined || String(value).trim() === '';

export function validateDraft(draft: FormDraft, driver: DriverInfo): ValidationErrors {
  const errors: ValidationErrors = {};
  if (draft.name.trim() === '') errors['name'] = 'connections.validation.required';
  for (const field of driver.fields) {
    if (field.key === 'password') continue;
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
  return errors;
}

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
  return null;
}
