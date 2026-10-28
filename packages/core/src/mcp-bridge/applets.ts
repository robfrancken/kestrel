import { suiteError } from '@suite/contracts';

import type { McpSourceModule, McpSources } from './sources';

// WP 5.18 plan §3.5: the sources applets lend the bridge, found at build time in src/applets/<id>/mcp.ts as release
// gates are (gates/index.ts). Kept apart from sources.ts, which the applets import, so the glob's imports form no
// cycle.

/** The sources of `modules`; INTERNAL for a file without any, or a source two files lend (a build mistake). */
export function collectMcpSources(modules: Record<string, McpSourceModule>): McpSources {
  const found: McpSources = {};
  for (const [file, module] of Object.entries(modules)) {
    if (!module.default) throw suiteError('INTERNAL', `${file} lends the agent bridge nothing`);
    for (const source of Object.keys(module.default))
      if (Object.hasOwn(found, source))
        throw suiteError('INTERNAL', `The agent bridge's ${source} source is lent twice (${file})`);
    Object.assign(found, module.default);
  }
  return found;
}

let discovered: McpSources | null = null;

export function mcpSources(): McpSources {
  discovered ??= collectMcpSources(import.meta.glob<McpSourceModule>('../applets/*/mcp.ts', { eager: true }));
  return discovered;
}
