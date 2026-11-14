import { z } from 'zod';

import { PhpRuntimeSchema, type PhpRuntime } from '#contracts/runtimes';

// The code applet's PHP picker (ROADMAP, "Run through Lerd's containerised PHP", 2.77.0): the PHP runtimes the core
// finds, each saying whether it can run code. Every usable runtime can, and so can Lerd's `php` wrapper, which runs PHP
// in a container that shares the user's folders at the same paths; it still never serves a site (`usable` stays
// false). Sail's and other container wrappers can't: their containers see only their own project.

export interface CodePhpRuntime extends PhpRuntime {
  runsCode: boolean;
}

export const CodePhpRuntimeSchema = PhpRuntimeSchema.extend({ runsCode: z.boolean() });
