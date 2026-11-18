import type { ExplainNode } from '@suite/contracts';

import { isObject, notAPlan, own, relationOf, scalarEntries, text, type Aliases, type Json } from './shared';

// The node tree of a MySQL or MariaDB JSON plan (WP 5.9 plan, Task D2). Both nest their steps as keys: `query_block`,
// `table`, `ordering_operation`, MariaDB's `filesort` and `temporary_table`, and so on. Each object under a key is a
// step named by that key, so a key this code has never seen still becomes a node and never throws. A list of objects
// is either a list of wrappers (`nested_loop: [{ table }, …]`), one step whose children are what they wrap, or a list
// of steps of their own (`attached_subqueries: [{ dependent, query_block }, …]`), told apart by whether the objects
// carry values of their own.

/** What a format makes of one step: everything but `id` and `children`. */
export type StepFields = (
  key: string,
  step: Json,
  data: ExplainNode['extra'],
) => Omit<ExplainNode, 'id' | 'children'>;

/**
 * Objects that describe a step rather than nest one (`cost_info`, MariaDB's `r_engine_stats`): their scalars are
 * passed to the format as `data`, as `<key>.<name>`, and they make no node.
 */
export type DataKeys = ReadonlySet<string>;

const hasValues = (json: Json): boolean =>
  Object.values(json).some((value) => !isObject(value) && !isList(value));

const isList = (value: unknown): value is Json[] =>
  Array.isArray(value) && value.length > 0 && value.every(isObject);

interface Pending {
  key: string;
  step: Json;
  /** The wrappers whose contents are this step's children too. */
  wrapped: Json[];
  into: ExplainNode[];
}

/** The steps nested in `json`, in order, as pending nodes. */
function nested(sources: Json[], dataKeys: DataKeys, into: ExplainNode[]): Pending[] {
  const found: Pending[] = [];
  for (const source of sources)
    for (const [key, value] of Object.entries(source)) {
      if (dataKeys.has(key)) continue;
      if (isObject(value)) found.push({ key, step: value, wrapped: [], into });
      else if (isList(value)) {
        if (value.some(hasValues)) for (const step of value) found.push({ key, step, wrapped: [], into });
        else found.push({ key, step: {}, wrapped: value, into });
      }
    }
  return found;
}

/** Node ids are `n<pre-order index>`, from `n1`. */
export function jsonTree(rootKey: string, root: Json, dataKeys: DataKeys, fields: StepFields): ExplainNode {
  const roots: ExplainNode[] = [];
  const stack: Pending[] = [{ key: rootKey, step: root, wrapped: [], into: roots }];
  let index = 0;
  for (let next = stack.pop(); next; next = stack.pop()) {
    const { key, step } = next;
    const data = scalarEntries(
      [...dataKeys].flatMap((name) => {
        const value = own(step, name);
        return isObject(value)
          ? Object.entries(value).map(([k, v]): [string, unknown] => [`${name}.${k}`, v])
          : [];
      }),
    );
    const node: ExplainNode = { id: `n${++index}`, ...fields(key, step, data), children: [] };
    next.into.push(node);
    // Pushed last-first, so they pop first-first: pre-order.
    const children = nested([step, ...next.wrapped], dataKeys, node.children);
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]!);
  }
  return roots[0]!;
}

/** The document a JSON plan cell holds. Throws INTERNAL, without echoing it, when it isn't an object. */
export function parsePlan(json: string): Json {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw notAPlan();
  }
  if (!isObject(parsed)) throw notAPlan();
  return parsed;
}

/** The top step: `query_block`, else (a layout this code doesn't know) the whole document as one generic step. */
export const topStep = (doc: Json): [key: string, step: Json] => {
  const block = own(doc, 'query_block');
  return isObject(block) ? ['query_block', block] : ['plan', doc];
};

/**
 * What both formats read the same way: a `table` step is named by its access type, reads `table_name` (an alias,
 * resolved), and reads the whole table when that type is `ALL`. Other steps are named by their key.
 */
export function stepShape(
  key: string,
  step: Json,
  aliases: Aliases,
): Pick<ExplainNode, 'type' | 'relation' | 'fullScan'> {
  if (key !== 'table') return { type: key, relation: null, fullScan: false };
  const access = text(own(step, 'access_type'));
  return {
    type: access ?? key,
    relation: relationOf(text(own(step, 'table_name')), aliases),
    fullScan: access === 'ALL',
  };
}

/** The first of `keys` the step has as text. */
export const firstText = (step: Json, keys: readonly string[]): string | null =>
  keys.map((key) => text(own(step, key))).find((value) => value !== null) ?? null;

/** The step's scalars but `mapped`, then the data objects' (`data`). */
export const extraOf = (
  step: Json,
  mapped: ReadonlySet<string>,
  data: ExplainNode['extra'],
): ExplainNode['extra'] => ({
  ...scalarEntries(Object.entries(step).filter(([key]) => !mapped.has(key))),
  ...data,
});
