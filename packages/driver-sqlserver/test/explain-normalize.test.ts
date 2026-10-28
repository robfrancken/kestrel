import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { ExplainPlanSchema, type ExplainNode } from '@suite/contracts';
import sax from 'sax';
import { describe, expect, it, vi } from 'vitest';

import { normalizeShowplan, SHOWPLAN_MAX_BYTES } from '../src/explain/normalize';

// WP 5.3 plan Task 4.3: showplan XML into ExplainPlan. explain/raw/ holds the plans (see its README); explain/golden/
// the normalised ones.

const RAW = path.join(import.meta.dirname, 'explain', 'raw');
const read = (name: string): string => readFileSync(path.join(RAW, name), 'utf8');
const NS = 'xmlns="http://schemas.microsoft.com/sqlserver/2004/07/showplan" Version="1.564"';

function nodes(root: ExplainNode): ExplainNode[] {
  const found: ExplainNode[] = [];
  const stack = [root];
  for (let node = stack.pop(); node; node = stack.pop()) {
    found.push(node);
    stack.push(...[...node.children].reverse());
  }
  return found;
}

describe('normalizeShowplan', () => {
  const files = readdirSync(RAW).filter((name) => name.endsWith('.xml'));

  it.each(files)('normalises %s as its golden file', async (name) => {
    const xml = read(name);
    const plan = normalizeShowplan(xml, name.includes('-actual'));
    expect(ExplainPlanSchema.parse(plan)).toEqual(plan);
    expect(plan.raw).toEqual({ format: 'text', text: xml });
    const { raw: _raw, ...rest } = plan;
    void _raw;
    await expect(`${JSON.stringify(rest, null, 2)}\n`).toMatchFileSnapshot(
      `explain/golden/${name.replace(/\.xml$/, '.plan.golden')}`,
    );
  });

  it('marks a clustered index scan as a full scan of its table', () => {
    const plan = normalizeShowplan(read('scan.xml'), false);
    expect(plan.root).toMatchObject({
      id: 's1',
      type: 'SELECT',
      detail: "SELECT * FROM suite_big WHERE label = N'row 5'",
    });
    const [scan] = plan.root.children;
    expect(scan).toMatchObject({
      id: 's1.n0',
      type: 'Clustered Index Scan',
      fullScan: true,
      estimatedRows: 1,
      totalCost: 0.912,
      actualRows: null,
      relation: { database: 'suite_x', schema: 'dbo', name: 'suite_big', kind: 'table' },
      extra: { index: 'PK__suite_bi__3213E83F', Parallel: false, EstimatedExecutionMode: 'Row' },
    });
    expect(plan).toMatchObject({ planningMs: 2, executionMs: null, analyzed: false });
  });

  it('marks seeks and lookups as no full scan', () => {
    const plan = normalizeShowplan(read('seek-lookup.xml'), false);
    expect(nodes(plan.root).map((node) => [node.type, node.fullScan])).toEqual([
      ['SELECT', null],
      ['Nested Loops', null],
      ['Index Seek', false],
      ['Key Lookup', false],
    ]);
  });

  it('sums actual counters over threads, per loop', () => {
    const plan = normalizeShowplan(read('scan-actual.xml'), true);
    expect(plan.root.children[0]).toMatchObject({
      actualRows: 0.5,
      loops: 2,
      actualTimeMs: 17,
      buffers: { hit: 587, read: 81, written: 0 },
      spilled: false,
    });
    expect(plan).toMatchObject({ planningMs: 2, executionMs: 18, analyzed: true });
  });

  it('marks a spill', () => {
    const plan = normalizeShowplan(read('hash-spill-actual.xml'), true);
    const [hash] = plan.root.children;
    expect(hash).toMatchObject({ type: 'Hash Match', spilled: true });
    expect(hash?.children.map((child) => child.spilled)).toEqual([false, false]);
  });

  it('roots a batch of several statements in a Batch node', () => {
    const plan = normalizeShowplan(read('batch.xml'), false);
    expect(plan.root.type).toBe('Batch');
    expect(plan.root.children.map((s) => [s.id, s.type, s.children.length])).toEqual([
      ['s1', 'ASSIGN', 0],
      ['s2', 'UPDATE', 1],
    ]);
  });

  it('caps a hostile plan nested 20,000 deep, without a stack overflow', () => {
    const depth = 20_000;
    const xml =
      `<ShowPlanXML ${NS}><BatchSequence><Batch><Statements><StmtSimple StatementText="x" StatementType="SELECT"><QueryPlan>` +
      '<RelOp NodeId="0" PhysicalOp="Nested Loops" LogicalOp="Inner Join">'.repeat(depth) +
      '</RelOp>'.repeat(depth) +
      '</QueryPlan></StmtSimple></Statements></Batch></BatchSequence></ShowPlanXML>';
    const plan = normalizeShowplan(xml, false);
    expect(plan.truncated).toBe(true);
    expect(nodes(plan.root).length).toBeLessThanOrEqual(65);
  });

  it('refuses a malformed plan', () => {
    expect(() => normalizeShowplan('<ShowPlanXML><StmtSimple>', false)).toThrow(
      expect.objectContaining({ code: 'QUERY_ERROR', message: "The server's plan couldn't be read." }),
    );
  });

  it('refuses a plan over 16 MB without parsing it', () => {
    const parser = vi.spyOn(sax, 'parser');
    const huge = `<ShowPlanXML ${NS}>${' '.repeat(SHOWPLAN_MAX_BYTES / 2)}</ShowPlanXML>`;
    expect(() => normalizeShowplan(huge, false)).toThrow(
      expect.objectContaining({ code: 'QUERY_ERROR', message: 'This plan is too large to show.' }),
    );
    expect(parser).not.toHaveBeenCalled();
    parser.mockRestore();
  });

  it('expands no external entity and fetches nothing', () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const xml =
      '<!DOCTYPE ShowPlanXML [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>' +
      `<ShowPlanXML ${NS}><BatchSequence><Batch><Statements><StmtSimple StatementText="&xxe;" StatementType="SELECT"/></Statements></Batch></BatchSequence></ShowPlanXML>`;
    let detail: string | null = null;
    try {
      detail = normalizeShowplan(xml, false).root.detail;
    } catch (error) {
      expect(error).toMatchObject({ code: 'QUERY_ERROR' });
    }
    expect(detail ?? '').not.toMatch(/root:/);
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });
});
