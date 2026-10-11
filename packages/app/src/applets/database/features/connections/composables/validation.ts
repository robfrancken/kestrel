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
