// @vitest-environment node
/// <reference types="node" />
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { WRAPPER_DEFAULTS } from '../scripts/defaults.mjs';

const commonDir = fileURLToPath(new URL('../src/common/', import.meta.url));
const doc = readFileSync(`${commonDir}DEFAULTS.md`, 'utf8');
// Prettier pads table cells, so allow any spacing around the first cell.
const tableRows = new Set([...doc.matchAll(/^\|\s*`(Common\w+)`\s*\|/gm)].map((match) => match[1]));

describe('DEFAULTS.md (WP 0.3 acceptance criterion 7)', () => {
  it('lists every wrapper default', () => {
    expect(Object.keys(WRAPPER_DEFAULTS).filter((wrapper) => !tableRows.has(wrapper))).toEqual([]);
  });

  it('lists every render-function wrapper', () => {
    const renderFunctionWrappers = readdirSync(commonDir, { recursive: true, encoding: 'utf8' })
      .map((file) => /(?:^|[\\/])(Common\w+)\.ts$/.exec(file)?.[1])
      .filter((name): name is string => name !== undefined);
    expect(renderFunctionWrappers.length).toBeGreaterThan(0);
    expect(renderFunctionWrappers.filter((wrapper) => !tableRows.has(wrapper))).toEqual([]);
  });
});
