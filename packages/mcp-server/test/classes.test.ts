import { MCP_TOOLS } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { MCP_TOOL_CLASSES, type ToolClass } from '../src/tools/classes';
import { SUITE_TOOLS } from '../src/tools/index';

describe('MCP_TOOL_CLASSES (plan §3.4.2)', () => {
  it('every tool has a class and none sends', () => {
    for (const tool of MCP_TOOLS) {
      expect(MCP_TOOL_CLASSES[tool], tool).toBeDefined();
      expect(MCP_TOOL_CLASSES[tool].sends, tool).toBe(false);
    }
    for (const tool of SUITE_TOOLS) expect(MCP_TOOL_CLASSES[tool.name].sends, tool.name).toBe(false);
  });

  it('a tool that sends cannot compile', () => {
    const sending = {
      privateData: 'rows',
      untrusted: 'rows',
      changes: 'no',
      // @ts-expect-error -- `sends` is the literal false: a class that sends data anywhere is a type error.
      sends: true,
    } satisfies ToolClass;
    expect(sending.sends).toBe(true);
  });

  it('only run_write changes anything', () => {
    const changing = MCP_TOOLS.filter((tool) => MCP_TOOL_CLASSES[tool].changes !== 'no');
    expect(changing).toEqual(['run_write']);
  });
});
