import vm from 'node:vm';

import { describe, expect, it } from 'vitest';

import { asciiSource } from '../build/ascii-source.mjs';

// The main and core bundles are written ASCII-only (PERF-2, #62): one non-ASCII character makes V8 keep the whole
// source as a two-byte string, which doubled the core's 0.9 MB source in memory.

const run = (code) => vm.runInNewContext(code);

describe('asciiSource', () => {
  it('escapes every non-ASCII character and keeps the rest', () => {
    const code = 'const quote = "it’s"; const math = "⁡"; // ’ in a comment\nconst plain = "a\\nb";';
    const out = asciiSource(code);
    expect(out).toMatch(/^[\0-\x7f]*$/);
    expect(out).toContain('const plain = "a\\nb";');
  });

  it('means the same in strings, templates and regular expressions, astral characters included', () => {
    const code = '[ "é—😀", `x${1}é`, /é+/.test("éé"), /😀/u.test("😀"), "😀".length ]';
    expect(run(asciiSource(code))).toEqual(run(code));
  });

  it('leaves ASCII-only code untouched', () => {
    const code = 'const a = 1;\n';
    expect(asciiSource(code)).toBe(code);
  });
});
