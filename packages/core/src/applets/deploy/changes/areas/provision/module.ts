import { brand } from '@suite/brand';
import type {
  ProvisionModuleId,
  ProvisionProfile,
  ProvisionStepId,
  ProvisionStepRequest,
  Server,
  ServerChangeRequest,
  ServerProbe,
} from '@suite/contracts';

import type { AreaInput, AreaPlan } from '#core/applets/deploy/changes/area';
import type { FirewallRead } from '#core/servers/firewall-read';
import { parseManaged } from '#core/applets/deploy/changes/header';
import type { LiveFile } from '#core/applets/deploy/changes/read';

// What a provisioning module is (deploy Phase 3 plan §3.4): a check over what the plan read on the Server (`done` when
// everything it adds is in place, null when the profile turns it off) and the requests it plans otherwise, in order:
// the `provision` area's own steps, or Phase 2's areas' requests (PHP, services, the firewall). A step is one change
// set of packages, argv commands and managed files, rendered from the step's own values only.

const exe = brand.executableName;

/** The managed files the steps write; the deploy user's keys file is `${keysDir}/<user>`. */
export const PROVISION_PATHS = {
  keysDir: `/etc/ssh/${exe}-keys`,
  keysDropIn: `/etc/ssh/sshd_config.d/00-${exe}-keys.conf`,
  hardening: `/etc/ssh/sshd_config.d/00-${exe}-hardening.conf`,
  swapUnit: `/etc/systemd/system/${exe}-swap.service`,
  swapFile: `/var/lib/${exe}/swapfile`,
  autoUpgrades: `/etc/apt/apt.conf.d/${exe}-auto-upgrades`,
  profile: `/etc/${exe}/provision.conf`,
} as const;

/** A user the plan asked about, as the Server has it. */
export interface ProvisionUser {
  uid: number;
  groups: string[];
  nopasswd: boolean;
  admin: boolean;
  primaryGroup: string | null;
  shell: string | null;
}

/** What a provisioning plan read on the Server besides the probe (provision/facts.ts); null when it didn't say. */
export interface ProvisionRead {
  /** `/run/systemd/system` is there. */
  systemd: boolean;
  /** `apt-get` and `dpkg-query` are. */
  apt: boolean;
  swapKb: number;
  rootFs: string | null;
  timezone: string | null;
  ntp: boolean | null;
  /** `/usr/share/zoneinfo` has the time zone asked for. */
  zoneKnown: boolean;
  /** This session's `$SSH_CONNECTION`, when it has four fields. */
  connection: string | null;
  /** Which of the packages provisioning names are installed. */
  packages: ReadonlySet<string>;
  /** systemd's word on the units provisioning names. */
  units: ReadonlyMap<string, { enabled: boolean; active: boolean }>;
  /**
   * The users asked for that exist: uid, groups (cut), NOPASSWD in `sudo -l -U` (read as root only), whether one of its
   * groups is an admin group (sudo, admin, wheel) however long its list, its primary group and its login shell (null
   * when not a plain name or path).
   */
  users: ReadonlyMap<string, ProvisionUser>;
  /** Which of the users' names are groups already (useradd --user-group makes one of each). */
  existingGroups: ReadonlySet<string>;
  /** `/var/www`'s owner. */
  wwwOwner: string | null;
  /** `/var/www` is a link: no root step changes it (review of #330). */
  wwwLink: boolean;
  /** sshd_config or a drop-in holds a Match block (read as root only). */
  sshdMatch: boolean;
  /**
   * `sshd -T -C` for each login asked for (as root only): keyword → value (printable ASCII only), for the keywords
   * provisioning checks and those that limit who logs in (AllowUsers and the like).
   */
  sshd: ReadonlyMap<string, ReadonlyMap<string, string>>;
  /** The version `/usr/local/bin/composer --version` names. */
  composer: string | null;
  /** The major `node --version` names. */
  nodeMajor: number | null;
}

export interface ModuleInput {
  server: Server;
  probe: ServerProbe;
  profile: ProvisionProfile;
  facts: ProvisionRead;
  /** The managed files its check compares (`paths`), as the Server has them. */
  live: ReadonlyMap<string, LiveFile>;
  /** ufw as the firewall area reads it; null when ufw isn't installed, absent when the plan didn't read it. */
  firewall?: FirewallRead | null;
}

export interface ModuleCheck {
  /** What it found, in a few words ('nginx installed'). */
  found: string;
  /** Everything it adds is in place: it plans nothing. */
  done: boolean;
  /** What it plans when it isn't done, in the order the run applies them. */
  requests: ServerChangeRequest[];
  /**
   * The probe its requests plan against when it isn't the Server's now: the Server as the module's earlier change sets
   * leave it (PHP's CLI default, for a version the module installs first). The run plans each again with the real one.
   */
  probe?: ServerProbe;
}

export interface ProvisionModule {
  /** The packages and systemd units whose state its check reads (ProvisionRead' `packages` and `units`). */
  packages?: readonly string[];
  units?: readonly string[];
  /** The managed files its check compares with what it would write. */
  paths?(profile: ProvisionProfile): string[];
  /**
   * Null when the profile turns it off. Refuses a value the Server can't take (`swapUnsupported`, `timezoneUnknown`)
   * as INVALID_INPUT with its reason.
   */
  check(input: ModuleInput): ModuleCheck | null;
}

/** The request of step `S`: the plain steps share one member of the union, so it is narrowed by its `step`. */
export type StepRequest<S extends ProvisionStepId> = ProvisionStepRequest & { step: S };

/** One step of the `provision` area: the managed files it reads, and its change set (area.ts). */
export interface ProvisionStep<S extends ProvisionStepId> {
  paths(request: StepRequest<S>): string[];
  /** `inspected` is what the provisioning plan read; a step that needs it refuses without it. */
  plan(input: AreaInput<StepRequest<S>, ProvisionRead>): AreaPlan;
}

export type ProvisionSteps = { [S in ProvisionStepId]?: ProvisionStep<S> };
export type ProvisionModules = { [M in ProvisionModuleId]?: ProvisionModule };

/** The body under a managed file's header as the Server has it; null for a file that isn't there or isn't managed. */
export function managedBody(live: ReadonlyMap<string, LiveFile>, path: string): string | null {
  const file = live.get(path);
  return file?.kind === 'file' ? (parseManaged(file.text)?.body ?? null) : null;
}

/** `request` as the area's own step: the step and its values only. */
export const step = <R extends ProvisionStepRequest>(request: Omit<R, 'area'>): R =>
  ({ area: 'provision', ...request }) as R;

export const ARCHIVE = ['archive.ubuntu.com', 'security.ubuntu.com'];

export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
