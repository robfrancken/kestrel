import {
  EXPLAIN_MAX_DEPTH,
  EXPLAIN_MAX_NODES,
  EXPLAIN_RAW_MAX_BYTES,
  ExplainPlanSchema,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { capPlan } from '#core/explain/cap';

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

  it("keeps a driver's own truncated flag", () => {
    expect(capPlan(planOf(node('n1'), { truncated: true })).truncated).toBe(true);
  });
});
