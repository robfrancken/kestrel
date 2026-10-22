import {
  EXPLAIN_MAX_DEPTH,
  EXPLAIN_MAX_NODES,
  EXPLAIN_RAW_MAX_BYTES,
  ExplainPlanSchema,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import {
  capPlan,
  DETAIL_MAX_BYTES,
  EXTRA_MAX_KEYS,
  EXTRA_VALUE_MAX_BYTES,
  NODES_MAX_BYTES,
  TYPE_MAX_BYTES,
} from '#core/explain/cap';

import { chain, depthOf, node, nodes, planOf } from './support';

// Cutting a driver's plan to the contract's limits (WP 5.9 plan, Task E1; Review Focus 4): iteratively, nodes in
// pre-order, raw text on a whole UTF-8 character, `truncated` when anything was cut.

const bytes = (text: string): number => Buffer.byteLength(text, 'utf8');

describe('capPlan', () => {
  it('leaves a plan within the limits as it is', () => {
    const plan = planOf(node('n1', {}, [node('n2'), node('n3')]));
    expect(capPlan(plan)).toEqual(plan);
  });

  it(`cuts a 70-level plan to ${EXPLAIN_MAX_DEPTH} levels`, () => {
    const capped = capPlan(planOf(chain(70)));
    expect(depthOf(capped.root)).toBe(EXPLAIN_MAX_DEPTH);
    expect(capped.truncated).toBe(true);
    expect(ExplainPlanSchema.safeParse(capped).success).toBe(true);
  });

  it(`keeps the first ${EXPLAIN_MAX_NODES} nodes of 20,000, in pre-order`, () => {
    const wide = node(
      'n0',
      {},
      Array.from({ length: 199 }, (_, i) =>
        node(
          `a${i}`,
          {},
          Array.from({ length: 99 }, (__, j) => node(`a${i}-${j}`)),
        ),
      ),
    );
    expect(nodes(wide)).toHaveLength(1 + 199 * 100);
    const capped = capPlan(planOf(wide));
    const kept = nodes(capped.root).map((kept) => kept.id);
    expect(kept).toEqual(
      nodes(wide)
        .slice(0, EXPLAIN_MAX_NODES)
        .map((all) => all.id),
    );
    expect(capped.truncated).toBe(true);
    expect(ExplainPlanSchema.safeParse(capped).success).toBe(true);
  });

  it('walks a 100,000-deep plan without overflowing the stack', () => {
    const capped = capPlan(planOf(chain(100_000)));
    expect(depthOf(capped.root)).toBe(EXPLAIN_MAX_DEPTH);
  });

  it('cuts a 6 MiB raw text on a whole UTF-8 character within the limit', () => {
    // '€' is three bytes, so the limit falls inside one.
    const text = `${'a'.repeat(EXPLAIN_RAW_MAX_BYTES - 1)}${'€'.repeat(1024 * 1024)}`;
    const capped = capPlan(planOf(node('n1'), { raw: { format: 'json', text } }));
    expect(bytes(capped.raw.text)).toBeLessThanOrEqual(EXPLAIN_RAW_MAX_BYTES);
    expect(capped.raw.text).toBe('a'.repeat(EXPLAIN_RAW_MAX_BYTES - 1));
    expect(capped.raw.format).toBe('json');
    expect(capped.truncated).toBe(true);
    expect(ExplainPlanSchema.safeParse(capped).success).toBe(true);
  });

  it("cuts a node's type, detail and extra values on whole UTF-8 characters", () => {
    const long = '€'.repeat(1024 * 1024);
    const capped = capPlan(
      planOf(node('n1', { type: long, detail: long, extra: { note: long, rows: 5, ok: true, none: null } })),
    );
    expect(bytes(capped.root.type)).toBeLessThanOrEqual(TYPE_MAX_BYTES);
    expect(bytes(capped.root.detail ?? '')).toBeLessThanOrEqual(DETAIL_MAX_BYTES);
    expect(bytes(String(capped.root.extra['note']))).toBeLessThanOrEqual(EXTRA_VALUE_MAX_BYTES);
    expect(capped.root.detail?.endsWith('€')).toBe(true);
    expect(capped.root.extra).toMatchObject({ rows: 5, ok: true, none: null });
    expect(capped.truncated).toBe(true);
  });

  it(`keeps at most ${EXTRA_MAX_KEYS} extra properties`, () => {
    const extra = Object.fromEntries(Array.from({ length: 1_000 }, (_, i) => [`k${i}`, i]));
    const capped = capPlan(planOf(node('n1', { extra })));
    expect(Object.keys(capped.root.extra)).toEqual(Object.keys(extra).slice(0, EXTRA_MAX_KEYS));
    expect(capped.truncated).toBe(true);
  });

  it('keeps the whole plan within the 16 MB payload limit, cutting nodes past NODES_MAX_BYTES in pre-order', () => {
    // One shared string, so the driver's plan is cheap to build however large it serialises.
    const big = 'x'.repeat(1024 * 1024);
    const extra = Object.fromEntries(Array.from({ length: EXTRA_MAX_KEYS }, (_, i) => [`k${i}`, big]));
    const full = node(
      'n0',
      {},
      Array.from({ length: EXPLAIN_MAX_NODES - 1 }, (_, i) =>
        node(`n${i + 1}`, { type: big, detail: big, extra }),
      ),
    );
    const capped = capPlan(planOf(full, { raw: { format: 'json', text: big.repeat(6) } }));
    const kept = nodes(capped.root);
    expect(kept.length).toBeLessThan(EXPLAIN_MAX_NODES);
    expect(kept.map((n) => n.id)).toEqual(
      nodes(full)
        .slice(0, kept.length)
        .map((n) => n.id),
    );
    const nodeBytes = kept.reduce((sum, n) => sum + bytes(JSON.stringify({ ...n, children: [] })), 0);
    expect(nodeBytes).toBeLessThanOrEqual(NODES_MAX_BYTES);
    expect(bytes(JSON.stringify(capped))).toBeLessThan(16 * 1024 * 1024);
    expect(capped.truncated).toBe(true);
    expect(ExplainPlanSchema.safeParse(capped).success).toBe(true);
  });

  it("keeps a driver's own truncated flag", () => {
    expect(capPlan(planOf(node('n1'), { truncated: true })).truncated).toBe(true);
  });
});
