import { CORE_METHODS, type CoreMethodName } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { collectMockHandlers, loadMockHandlers } from '../src/runtime/core';
import { defineMockHandlers } from '../src/runtime/define';

// One mock handler file per namespace (WP 0.2 item 7), named as the later WPs' "May touch" lists expect.
function expectedFile(method: string): string {
  if (method.startsWith('drafts.') || method.startsWith('uiState.')) return 'workspace.ts';
  return `${method.split('.')[0] ?? ''}.ts`;
}

describe('mock handler discovery', () => {
  const handlers = collectMockHandlers(loadMockHandlers());
  const modules = loadMockHandlers();

  it('implements every method of spec 02 §5', () => {
    expect([...handlers.keys()].sort()).toEqual((Object.keys(CORE_METHODS) as CoreMethodName[]).sort());
  });

  it('puts each method in its namespace file', () => {
    for (const [path, module] of Object.entries(modules))
      for (const method of Object.keys(module.default ?? {}))
        expect(path.endsWith(`/${expectedFile(method)}`), method).toBe(true);
    expect(Object.keys(modules).some((path) => path.endsWith('/console.ts'))).toBe(true);
  });

  it('throws when an applet folder registers another namespace', () => {
    const one = { default: defineMockHandlers({ 'drivers.list': () => [] }) };
    expect(() => collectMockHandlers({ '../applets/scratchpad/handlers/run.ts': one })).toThrow(
      /applets\/scratchpad\/handlers\/run\.ts registers drivers\.list; applet scratchpad registers only scratchpad\.\* methods/,
    );
    expect(() => collectMockHandlers({ '../applets/drivers/handlers/x.ts': one })).not.toThrow();
  });

  it('throws when two files register one method', () => {
    const one = { default: defineMockHandlers({ 'drivers.list': () => [] }) };
    expect(() => collectMockHandlers({ './a.ts': one, './b.ts': one })).toThrow(
      /drivers\.list is registered twice/,
    );
    expect(() => collectMockHandlers({ './c.ts': { default: { 'no.such': () => null } as never } })).toThrow(
      /unknown method/,
    );
  });
});
