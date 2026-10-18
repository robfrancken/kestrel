import { z } from 'zod';

// Run-code design §3.2 "Encodes": the loader's bounded encoding of a PHP value (depth 6, 500 items per list,
// 1 MB in all, strings over 10 kB cut). Anything cut off is marked `truncated`. Query-lens design §6.1 adds the
// model's hidden attributes and the redacted node of stored runs and exports.

export interface CodeEntry {
  key: string | number;
  value: CodeValueNode;
}

export interface CodeProperty {
  name: string;
  visibility: 'public' | 'protected' | 'private';
  value: CodeValueNode;
}

export type CodeValueNode =
  | { type: 'null' }
  | { type: 'bool'; value: boolean }
  | { type: 'int'; value: string } // decimal text: exact for 64-bit ints
  | { type: 'float'; value: number | 'NAN' | 'INF' | '-INF' }
  | { type: 'string'; value: string; length: number; truncated: boolean } // length in bytes before cutting
  | { type: 'array'; count: number; list: boolean; items: CodeEntry[]; truncated: boolean }
  | { type: 'object'; class: string; id: number; properties: CodeProperty[]; truncated: boolean }
  | {
      type: 'model';
      class: string;
      id: number;
      key: string | number | null;
      exists: boolean;
      hidden?: string[]; // Laravel's $hidden, as the loader reads it
      attributes: CodeEntry[];
      relations: CodeEntry[];
      truncated: boolean;
    }
  | { type: 'collection'; class: string; id: number; count: number; items: CodeEntry[]; truncated: boolean }
  | { type: 'date'; class: string; iso: string; timezone: string }
  | { type: 'enum'; class: string; case: string; value: string | number | null }
  | { type: 'resource'; kind: string }
  | { type: 'closure'; file: string | null; line: number | null }
  | { type: 'truncated'; reason: 'depth' | 'size' | 'recursion'; class: string | null }
  | { type: 'redacted'; reason: 'key' | 'hidden' | 'pattern' }; // only in stored runs and exports, never live

// beyond spec §7: a shared constant, so the core and the mock redact the same keys.
/**
 * Keys whose values history and exports redact (§6.1). A substring match, ignoring case: best effort, so
 * `tokenizer_mode` is redacted too.
 */
export const CODE_SECRET_KEY_PATTERN =
  /password|passwd|secret|token|api[_-]?key|private[_-]?key|credential|authorization|cookie|session/i;

/** A trace frame. `file` is 'code://<scratchpadName>' for the scratchpad's own lines; `call` is 'Class->method',
 *  'Class::method' or 'fn'. */
export interface CodeTraceFrame {
  file: string | null;
  line: number | null;
  call: string;
  vendor: boolean;
}

const count = z.number().int().nonnegative();
/** spl_object_id(): ties together nodes that are the same PHP object. */
const objectId = z.number().int();

const entrySchema: z.ZodType<CodeEntry> = z.object({
  key: z.union([z.string(), z.number().int()]),
  get value() {
    return CodeValueNodeSchema;
  },
});

const propertySchema: z.ZodType<CodeProperty> = z.object({
  name: z.string(),
  visibility: z.enum(['public', 'protected', 'private']),
  get value() {
    return CodeValueNodeSchema;
  },
});

export const CodeValueNodeSchema: z.ZodType<CodeValueNode> = z.lazy(() =>
  z.discriminatedUnion('type', [
    z.object({ type: z.literal('null') }),
    z.object({ type: z.literal('bool'), value: z.boolean() }),
    z.object({ type: z.literal('int'), value: z.string().regex(/^-?\d+$/) }),
    z.object({ type: z.literal('float'), value: z.union([z.number(), z.enum(['NAN', 'INF', '-INF'])]) }),
    z.object({ type: z.literal('string'), value: z.string(), length: count, truncated: z.boolean() }),
    z.object({
      type: z.literal('array'),
      count,
      list: z.boolean(),
      items: z.array(entrySchema),
      truncated: z.boolean(),
    }),
    z.object({
      type: z.literal('object'),
      class: z.string(),
      id: objectId,
      properties: z.array(propertySchema),
      truncated: z.boolean(),
    }),
    z.object({
      type: z.literal('model'),
      class: z.string(),
      id: objectId,
      key: z.union([z.string(), z.number(), z.null()]),
      exists: z.boolean(),
      hidden: z.array(z.string()).optional(),
      attributes: z.array(entrySchema),
      relations: z.array(entrySchema),
      truncated: z.boolean(),
    }),
    z.object({
      type: z.literal('collection'),
      class: z.string(),
      id: objectId,
      count,
      items: z.array(entrySchema),
      truncated: z.boolean(),
    }),
    z.object({ type: z.literal('date'), class: z.string(), iso: z.string(), timezone: z.string() }),
    z.object({
      type: z.literal('enum'),
      class: z.string(),
      case: z.string(),
      value: z.union([z.string(), z.number(), z.null()]),
    }),
    z.object({ type: z.literal('resource'), kind: z.string() }),
    z.object({ type: z.literal('closure'), file: z.string().nullable(), line: z.number().int().nullable() }),
    z.object({
      type: z.literal('truncated'),
      reason: z.enum(['depth', 'size', 'recursion']),
      class: z.string().nullable(),
    }),
    z.object({ type: z.literal('redacted'), reason: z.enum(['key', 'hidden', 'pattern']) }),
  ]),
);

export const CodeTraceFrameSchema = z.object({
  file: z.string().nullable(),
  line: z.number().int().nullable(),
  call: z.string(),
  vendor: z.boolean(),
});
