import { brand } from '@suite/brand';

import type { RootPrivilege } from './probe';

// How a login reads as root (monitor applet design §4.2): as root itself, through passwordless sudo, or, for the
// monitor applet's own login (§4.8, WP 16.14), through its read helper, by subcommand: `sudo -n -- <helper> <read>`,
// which one sudoers line allows and nothing else. The shared reads that run as root (the audit, ufw's) take each.

export type RootReads = RootPrivilege | 'helper';

/**
 * The bash `r()` a script runs root's commands with: as root itself, through `sudo -n --` (which never prompts), or
 * not at all (null, and the read helper, which runs by subcommand instead). `closed` gives each command /dev/null for
 * stdin; `kept` leaves the script's own, for a script that hands root its input (a secret written over stdin).
 */
export function rootFunction(root: RootReads | null, stdin: 'closed' | 'kept'): string {
  const input = stdin === 'closed' ? ' </dev/null' : '';
  if (root === 'sudo') return `r() { sudo -n -- "$@"${input}; }`;
  return root === 'root' ? `r() { "$@"${input}; }` : 'r() { return 1; }';
}

const exe = brand.executableName;

/** The monitor login, its read helper, the logs the helper may read, and the sudoers line that allows it. */
export const MONITOR_READ = {
  /** The key-only login, in `adm` and `systemd-journal`, never `docker`. */
  user: `${exe}-monitor`,
  home: `/var/lib/${exe}-monitor`,
  groups: ['adm', 'systemd-journal'],
  folder: `/usr/local/lib/${exe}`,
  helper: `/usr/local/lib/${exe}/monitor-read`,
  sources: `/etc/${exe}/monitor-sources.conf`,
  sudoers: `/etc/sudoers.d/${exe}-monitor`,
} as const;
