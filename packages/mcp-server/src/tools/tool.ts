import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import type { McpTool } from '@suite/contracts';
import { z } from 'zod';

import type { Bridge } from '../bridge-client';
import { errorText, failure } from './errors';

/** A tool as the server lists and calls it. Results are text only: no `structuredContent`, no `outputSchema` (plan §2 item 5). */
export interface SuiteTool {
  readonly name: McpTool;
  /** `tools/list`'s entry. */
  readonly listing: Tool;
  call(bridge: Bridge, args: unknown): Promise<CallToolResult>;
}

interface ToolSpec<S extends z.ZodObject> {
  name: McpTool;
  title: string;
  description: string;
  input: S;
  /** False only for `run_write`. */
  readOnly: boolean;
  /** The result's text: our own line, or an envelope around what the bridge returned. */
  run(bridge: Bridge, input: z.output<S>): Promise<string>;
}

export function defineTool<S extends z.ZodObject>(spec: ToolSpec<S>): SuiteTool {
  return {
    name: spec.name,
    listing: {
      name: spec.name,
      title: spec.title,
      description: spec.description,
      inputSchema: z.toJSONSchema(spec.input) as Tool['inputSchema'],
      annotations: { title: spec.title, readOnlyHint: spec.readOnly, openWorldHint: false },
    },
    async call(bridge, args) {
      const input = spec.input.safeParse(args ?? {});
      if (!input.success)
        return failure(`Invalid arguments for ${spec.name}:\n${z.prettifyError(input.error)}`);
      try {
        return { content: [{ type: 'text', text: await spec.run(bridge, input.data) }] };
      } catch (error) {
        return failure(errorText(error));
      }
    },
  };
}

/** "1 row", "2 rows". */
export function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}
