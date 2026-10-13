import { describe, expect, it } from 'vitest';

import { classify, createStatementStream, splitStatements } from '../src/index';

// WP 1.4 acceptance criterion 3, run with SUITE_BENCH=1: a 1 GB generated dump streams at ≥ 50 MB/s with memory under
// 64 MB, a 1 MB script splits in < 100 ms, and 10,000 statements classify in < 200 ms. The numbers are printed so the PR can quote them. Rates are measured in
// this process's CPU time, so a busy machine (other test runs, parallel worktrees) doesn't fail them; wall time is
// printed too.

const bench = process.env.SUITE_BENCH === '1' ? describe : describe.skip;

/** About `size` characters of dump-like SQL: inserts with awkward strings, comments, a function with a dollar body. */
function dumpBlock(size: number): string {
  const parts: string[] = [];
  let length = 0;
  for (let i = 0; length < size; i++) {
    const part =
      i % 50 === 0
        ? `-- Name: f${i}; Type: FUNCTION\nCREATE FUNCTION f${i}() RETURNS int LANGUAGE plpgsql AS $$\nBEGIN\n  RETURN ${i}; -- ;\nEND\n$$;\n`
        : `INSERT INTO public.suite_big (id, name, note) VALUES (${i}, 'name ${i}; it''s', E'line\\n${i} /* ; */'), (${i + 1}, "x", NULL);\n`;
    parts.push(part);
    length += part.length;
  }
  return parts.join('');
}

bench('benchmarks', () => {
  it('streams a 1 GB dump at ≥ 50 MB/s with under 64 MB of memory', () => {
    const block = dumpBlock(1024 * 1024);
    const chunkSize = 64 * 1024;
    // Cut the block into chunks once, at an odd size so boundaries fall inside tokens.
    const chunks: string[] = [];
    for (let at = 0; at < block.length; at += chunkSize - 7) chunks.push(block.slice(at, at + chunkSize - 7));
    const repeats = Math.ceil((1024 * 1024 * 1024) / block.length);

    globalThis.gc?.();
    const baseline = process.memoryUsage().heapUsed;
    let peak = baseline;
    let statements = 0;
    const started = performance.now();
    const cpuStarted = process.cpuUsage();
    const stream = createStatementStream('postgres');
    for (let r = 0; r < repeats; r++) {
      for (const chunk of chunks) statements += stream.push(chunk).length;
      if (r % 16 === 0) peak = Math.max(peak, process.memoryUsage().heapUsed);
    }
    statements += stream.end().length;
    const wall = (performance.now() - started) / 1000;
    const cpu = process.cpuUsage(cpuStarted);
    const seconds = (cpu.user + cpu.system) / 1e6;
    peak = Math.max(peak, process.memoryUsage().heapUsed);

    const megabytes = (repeats * block.length) / (1024 * 1024);
    const rate = megabytes / seconds;
    const memory = (peak - baseline) / (1024 * 1024);
    console.log(
      `stream: ${megabytes.toFixed(0)} MB, ${statements} statements in ${seconds.toFixed(1)} s CPU (${wall.toFixed(1)} s wall) = ${rate.toFixed(0)} MB/s; heap growth ${memory.toFixed(1)} MB`,
    );
    expect(statements).toBe(repeats * splitStatements(block, 'postgres').length);
    expect(rate).toBeGreaterThanOrEqual(50);
    expect(memory).toBeLessThan(64);
  }, 600_000);

  it('splits a 1 MB script in < 100 ms', () => {
    const script = dumpBlock(1024 * 1024);
    splitStatements(script, 'postgres'); // warm up
    const started = process.cpuUsage();
    const count = splitStatements(script, 'postgres').length;
    const cpu = process.cpuUsage(started);
    const elapsed = (cpu.user + cpu.system) / 1000;
    console.log(`split: 1 MB, ${count} statements in ${elapsed.toFixed(1)} ms CPU`);
    expect(elapsed).toBeLessThan(100);
  });

  it('classifies 10,000 statements in < 200 ms', () => {
    const statements = splitStatements(dumpBlock(2 * 1024 * 1024), 'postgres')
      .slice(0, 10_000)
      .map((range) => range.text);
    expect(statements).toHaveLength(10_000);
    for (const statement of statements.slice(0, 500)) classify(statement, 'postgres'); // warm up
    const started = process.cpuUsage();
    for (const statement of statements) classify(statement, 'postgres');
    const cpu = process.cpuUsage(started);
    const elapsed = (cpu.user + cpu.system) / 1000;
    console.log(`classify: 10,000 statements in ${elapsed.toFixed(1)} ms CPU`);
    expect(elapsed).toBeLessThan(200);
  });
});
