import { describe, expect, it } from 'vitest';

import { footprintFromTrace, parsePhysFootprint } from '../footprint.ts';

// PERF-2 gates on the private footprint (00 §6, 04 §6): Chromium's `private_footprint_bytes` from a memory-infra
// trace, or macOS `phys_footprint` from `footprint` where the trace has none.

const MB = 1024 * 1024;
const hex = (mb: number): string => Math.round(mb * MB).toString(16);
const dump = (pid: number, ts: number, mb: number | null) => ({
  ph: 'v',
  pid,
  ts,
  name: 'periodic_interval',
  args: { dumps: { process_totals: mb === null ? {} : { private_footprint_bytes: hex(mb) } } },
});

describe('footprintFromTrace', () => {
  it('takes the latest private footprint of each process asked for, in MB', () => {
    const events = [
      dump(1, 10, 50),
      dump(1, 20, 55),
      dump(2, 15, 70),
      { ph: 'M', pid: 1, ts: 0, name: 'process_name' },
    ];
    expect(footprintFromTrace(events, [1, 2])).toEqual({ 1: 55, 2: 70 });
  });

  it('accepts a trace wrapped in { traceEvents }', () => {
    expect(footprintFromTrace({ traceEvents: [dump(3, 1, 12.5)] }, [3])).toEqual({ 3: 12.5 });
  });

  it('ignores processes not asked for, such as the tracing service', () => {
    expect(footprintFromTrace([dump(1, 1, 40), dump(9, 1, 20)], [1])).toEqual({ 1: 40 });
  });

  it('leaves out a process whose dumps have no totals', () => {
    expect(footprintFromTrace([dump(1, 1, null), dump(2, 1, 30)], [1, 2])).toEqual({ 2: 30 });
  });
});

describe('parsePhysFootprint', () => {
  it('reads each process’s footprint from `footprint` output', () => {
    const text = [
      '======================================================================',
      'Electron [101]: 64-bit    Footprint: 55 MB (16384 bytes per page)',
      '======================================================================',
      '  Dirty  (Swapped)      Clean  Reclaimable    Regions    Category',
      '======================================================================',
      'Electron Helper (Renderer) [102]: 64-bit    Footprint: 1536 KB (16384 bytes per page)',
      '======================================================================',
      'Electron Helper [103]: 64-bit    Footprint: 1.5 GB (16384 bytes per page)',
    ].join('\n');
    expect(parsePhysFootprint(text)).toEqual({ 101: 55, 102: 1.5, 103: 1536 });
  });
});
