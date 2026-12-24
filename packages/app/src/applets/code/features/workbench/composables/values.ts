import type { CodeValueNode } from '@suite/contracts';

// How the value tree reads a node (run-code design §3.2 "Encodes", §6 "Output"): a one-line summary, and its children.
// Query-lens design §6.1: a model's attributes Laravel hides are marked, and a stored run's redacted values say so.

type Translate = (key: string, params?: Record<string, unknown>) => string;

/** Children an open node shows at a time; "Show more" adds as many again (a list can hold 500). */
export const TREE_PAGE = 50;

export interface ValueChild {
  /** Stable within its parent: the key or property name. */
  key: string;
  node: CodeValueNode;
  /** A relation of a model, an attribute its `$hidden` lists, or a property's visibility when it isn't public. */
  note: 'relation' | 'hidden' | 'protected' | 'private' | null;
}

/** The longest key, in characters, the tree's key column grows to; a longer one truncates, with its tooltip. */
export const KEY_COLUMN_MAX = 24;

/** The key column's width for a node's children, in `ch` of the tree's mono font: the longest key and a space. */
export function keyColumnCh(children: readonly ValueChild[]): number {
  let longest = 0;
  for (const child of children) longest = Math.max(longest, child.key.length);
  return Math.min(longest, KEY_COLUMN_MAX) + 1;
}

/** The class name without its namespace. */
export const shortClass = (name: string): string => name.slice(name.lastIndexOf('\\') + 1);

/** The children a node opens to; null for a value with none. */
export function childrenOf(node: CodeValueNode): ValueChild[] | null {
  switch (node.type) {
    case 'array':
    case 'collection':
      return node.items.map((entry) => ({ key: String(entry.key), node: entry.value, note: null }));
    case 'model': {
      const hidden = new Set(node.hidden ?? []);
      return [
        ...node.attributes.map((entry): ValueChild => ({
          key: String(entry.key),
          node: entry.value,
          note: hidden.has(String(entry.key)) ? 'hidden' : null,
        })),
        ...node.relations.map((entry): ValueChild => ({
          key: String(entry.key),
          node: entry.value,
          note: 'relation',
        })),
      ];
    }
    case 'object':
      return node.properties.map((property) => ({
        key: property.name,
        node: property.value,
        note: property.visibility === 'public' ? null : property.visibility,
      }));
    default:
      return null;
  }
}

/** Items the encoder left out of a list (500 per list); 0 when it kept them all. */
export function hiddenCount(node: CodeValueNode): number {
  return (node.type === 'array' || node.type === 'collection') && node.truncated
    ? Math.max(0, node.count - node.items.length)
    : 0;
}

/** A node on one line: `App\Models\User #42`, `Collection (3)`, `"Ada"`, `Status::Active`. */
export function summarize(node: CodeValueNode, t: Translate): string {
  switch (node.type) {
    case 'null':
      return 'null';
    case 'bool':
      return node.value ? 'true' : 'false';
    case 'int':
      return node.value;
    case 'float':
      return String(node.value);
    case 'string':
      return `"${node.value}${node.truncated ? '…' : ''}"`;
    case 'array':
      return t('code.value.array', { count: node.count });
    case 'collection':
      return t('code.value.collection', { class: shortClass(node.class), count: node.count });
    case 'model':
      return node.exists && node.key !== null
        ? t('code.value.model', { class: node.class, key: String(node.key) })
        : t('code.value.modelNew', { class: node.class });
    case 'object':
      return node.class;
    case 'date':
      return `${node.iso} ${node.timezone}`;
    case 'enum':
      return `${shortClass(node.class)}::${node.case}`;
    case 'resource':
      return t('code.value.resource', { kind: node.kind });
    case 'closure':
      return node.file === null
        ? t('code.value.closure')
        : t('code.value.closureAt', { file: node.file, line: node.line ?? '?' });
    case 'truncated':
      return t(`code.value.truncated.${node.reason}`, { class: node.class ?? t('code.value.aValue') });
    case 'redacted':
      return t('code.value.redacted');
  }
}
