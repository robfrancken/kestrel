import { brand } from '@suite/brand';

import type { RootPrivilege } from './probe';

// How a login reads as root (monitor applet design §4.2): as root itself, through passwordless sudo, or, for the
// monitor applet's own login (§4.8, WP 16.14), through its read helper, by subcommand: `sudo -n -- <helper> <read>`,
// which one sudoers line allows and nothing else. The shared reads that run as root (the audit, ufw's) take each.

export type RootReads = RootPrivilege | 'helper';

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
