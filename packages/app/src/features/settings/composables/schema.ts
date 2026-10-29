import { SettingsSchema, type SettingKey } from '@suite/contracts';

// Schema-driven controls (WP 2.7 item 2): reads the contracts' zod schema for a setting and says which control edits
// it. boolean → switch, enum → select, number → number input with its range, string → input, string record →
// key/value editor, object of those → one control per field, array of an enum → one checkbox per option. Anything
// else needs a custom section (the keymap). `general.language` is a string the language picker edits (WP 5.22).

export type ControlDescriptor =
  | { kind: 'boolean' }
  | { kind: 'enum'; options: string[] }
  | { kind: 'enumList'; options: string[] }
  | { kind: 'number'; min: number | null; max: number | null; integer: boolean }
  | { kind: 'string' }
  | { kind: 'language' }
  | { kind: 'record' }
  | { kind: 'object'; fields: { name: string; control: ControlDescriptor }[] }
  | { kind: 'custom' };

/** The parts of a zod 4 schema this file reads. */
interface ZodLike {
  def: { type: string };
  options?: readonly unknown[];
  minValue?: number | null;
  maxValue?: number | null;
  isInt?: boolean;
  valueType?: ZodLike;
  element?: ZodLike;
  shape?: Record<string, ZodLike>;
}

/** Bounds as wide as a safe integer mean "no bound". */
const bound = (value: number | null | undefined): number | null =>
  value === null ||
  value === undefined ||
  !Number.isFinite(value) ||
  Math.abs(value) >= Number.MAX_SAFE_INTEGER
    ? null
    : value;

function describe(schema: ZodLike, nested: boolean): ControlDescriptor {
  switch (schema.def.type) {
    case 'boolean':
      return { kind: 'boolean' };
    case 'enum':
      return { kind: 'enum', options: (schema.options ?? []).map(String) };
    case 'number':
      return {
        kind: 'number',
        min: bound(schema.minValue),
        max: bound(schema.maxValue),
        integer: schema.isInt === true,
      };
    case 'string':
      return { kind: 'string' };
    case 'array':
      return !nested && schema.element?.def.type === 'enum'
        ? { kind: 'enumList', options: (schema.element.options ?? []).map(String) }
        : { kind: 'custom' };
    case 'record':
      return !nested && schema.valueType?.def.type === 'string' ? { kind: 'record' } : { kind: 'custom' };
    case 'object': {
      if (nested) return { kind: 'custom' };
      const fields = Object.entries(schema.shape ?? {}).map(([name, field]) => ({
        name,
        control: describe(field, true),
      }));
      return fields.every((f) => f.control.kind !== 'custom')
        ? { kind: 'object', fields }
        : { kind: 'custom' };
    }
    default:
      return { kind: 'custom' };
  }
}

export function describeSetting(key: SettingKey): ControlDescriptor {
  if (key === 'general.language') return { kind: 'language' };
  return describe(SettingsSchema.shape[key].unwrap(), false);
}
