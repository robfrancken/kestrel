import { fingerprint } from './fingerprint';
import { parse } from './parse';
import { redact } from './redact';
import type { LogPipeline } from './types';

// Monitor applet design §4.5 and §7 (WP 16.4): the log pipeline {applet.monitor}'s service takes (16.5), as pure
// functions: parse a chunk (carrying an open multi-line entry), redact each entry before it is stored, and fingerprint
// a redacted entry at error level and above.

export const logPipeline: LogPipeline = { parse, redact, fingerprint };

export { fingerprint, parse, redact };
export type * from './types';
