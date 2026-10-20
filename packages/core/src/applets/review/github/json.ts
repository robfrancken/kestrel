import { GitShaSchema, isRefName, suiteError } from '@suite/contracts';

import type { PostedItem, RawPull } from './api';

// Review design §3.2: reading what GitHub sends, defensively. A malformed item is skipped or refused, never trusted.

export type Json = Record<string, unknown>;

export const obj = (value: unknown): Json | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null;
export const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);
export const int = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) ? value : null;
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
export const idOf = (value: unknown): string | null => {
  const id = obj(value)?.['id'];
  return typeof id === 'number' || typeof id === 'string' ? String(id) : null;
};

export function malformed(what: string): never {
  throw suiteError('IO_ERROR', `GitHub sent an unexpected answer for ${what}`);
}

export function rawPull(value: unknown): RawPull | null {
  const pull = obj(value);
  const head = obj(pull?.['head']);
  const base = obj(pull?.['base']);
  const number = int(pull?.['number']);
  const title = str(pull?.['title']);
  const url = str(pull?.['html_url']);
  const login = str(obj(pull?.['user'])?.['login']);
  const headRef = str(head?.['ref']);
  const headSha = str(head?.['sha']);
  const baseRef = str(base?.['ref']);
  const updatedAt = str(pull?.['updated_at']);
  if (
    number === null ||
    number < 1 ||
    title === null ||
    url === null ||
    login === null ||
    headRef === null ||
    !isRefName(headRef) ||
    baseRef === null ||
    !isRefName(baseRef) ||
    !GitShaSchema.safeParse(headSha).success ||
    updatedAt === null
  )
    return null;
  const headRepo = str(obj(head?.['repo'])?.['full_name']);
  const baseRepo = str(obj(base?.['repo'])?.['full_name']);
  return {
    number,
    title,
    url,
    author: { login, association: str(pull?.['author_association']) ?? 'NONE' },
    headRef,
    headSha: headSha!,
    baseRef,
    // A fork's head repository has another name; a deleted fork has none.
    fork: headRepo === null || headRepo !== baseRepo,
    draft: pull?.['draft'] === true,
    updatedAt,
  };
}

export function posted(answer: unknown, what: string): PostedItem {
  const id = idOf(answer);
  if (id === null) malformed(what);
  return { id, url: str(obj(answer)?.['html_url']) };
}
