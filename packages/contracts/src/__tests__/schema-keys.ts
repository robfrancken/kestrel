import type { z } from 'zod';

// A test helper shared by the applets' contract tests: which keys a params schema accepts, so a test can refuse a
// secret-looking one (deploy Phase 2 plan §3.3, review Phase 2 plan §4.2).

/** Every object key a zod schema accepts, at any depth, with its path. */
export function schemaKeys(schema: z.ZodType, path = ''): string[] {
  const def = (schema as unknown as { _zod: { def: Record<string, unknown> } })._zod.def;
  const inner = (key: string) => schemaKeys(def[key] as z.ZodType, path);
  switch (def['type']) {
    case 'object':
      return Object.entries(def['shape'] as Record<string, z.ZodType>).flatMap(([key, value]) => [
        `${path}${key}`,
        ...schemaKeys(value, `${path}${key}.`),
      ]);
    case 'array':
      return inner('element');
    case 'optional':
    case 'nullable':
    case 'default':
    case 'prefault':
    case 'readonly':
    case 'nonoptional':
    case 'catch':
      return inner('innerType');
    case 'pipe':
      return [...inner('in'), ...inner('out')];
    case 'union':
      return (def['options'] as z.ZodType[]).flatMap((option) => schemaKeys(option, path));
    case 'intersection':
      return [...inner('left'), ...inner('right')];
    case 'record':
      return inner('valueType');
    case 'tuple':
      return (def['items'] as z.ZodType[]).flatMap((item) => schemaKeys(item, path));
    default:
      return [];
  }
}
