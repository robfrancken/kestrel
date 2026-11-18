import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { brand } from '@suite/brand';
import { describe, expect, it } from 'vitest';

import catalog from '../locales/en.json';

// The integration feature's text (03 §11): every key of its catalog used, and no product or applet name written.

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sources(full);
    return /\.(ts|vue)$/.test(entry.name) ? [full] : [];
  });
}

function leaves(node: unknown, prefix = ''): [string, string][] {
  if (typeof node === 'string') return [[prefix, node]];
  return Object.entries(node as Record<string, unknown>).flatMap(([key, value]) =>
    leaves(value, prefix ? `${prefix}.${key}` : key),
  );
}

describe('the integration feature’s text', () => {
  const strings = leaves(catalog);
  const text = sources(root)
    .map((file) => readFileSync(file, 'utf8'))
    .join('\n');
  /** Keys built at run time (`review.approval.state.${state}`): every key under such a prefix counts as used. */
  const dynamic = [...text.matchAll(/`(review\.[a-zA-Z.]*\.)\$\{/g)].map((m) => m[1] ?? '');

  it('uses every key of its catalog', () => {
    const unused = strings
      .map(([key]) => key)
      .filter((key) => !text.includes(`'${key}'`) && !dynamic.some((prefix) => key.startsWith(prefix)));
    expect(unused).toEqual([]);
  });

  it('never writes the product or an applet name', () => {
    const names = [brand.name, ...Object.values(brand.applets).map((applet) => applet.name)];
    expect(strings.filter(([, value]) => names.some((name) => value.includes(name)))).toEqual([]);
  });
});
