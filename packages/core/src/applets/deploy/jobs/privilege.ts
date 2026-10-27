import { withBrand } from '@suite/brand';
import type { ServerPrivilege } from '@suite/contracts';

import { refusal } from '../refusals';

// What needs root (deploy Phase 2 plan §3.3, D8): each privileged command runs as `sudo -n -- <argv>`, or as it is when
// the SSH user is root; never a shell string under sudo, and never with a password. Without root or passwordless
// sudo, every change set refuses `sudoRequired` before it plans anything. No method, prompt or record carries a sudo
// password.

/** The privileges a change set can run with. */
export type RootPrivilege = Extract<ServerPrivilege, 'root' | 'sudo'>;

/** What to do about a user without root or passwordless sudo: the sudoers line to add. */
export const sudoRequiredHint = (user: string): string =>
  withBrand(
    `Add the line "${user} ALL=(ALL) NOPASSWD: ALL" with visudo, or use the root account. {brand} never asks for a sudo password.`,
  );

/** INVALID_INPUT `sudoRequired` unless `user` is root or has passwordless sudo; the hint names the sudoers line. */
export function requireRoot(privilege: ServerPrivilege, user: string): RootPrivilege {
  if (privilege === 'root' || privilege === 'sudo') return privilege;
  throw refusal(
    'INVALID_INPUT',
    'sudoRequired',
    `${user} can’t run commands as root without a password on this Server`,
    sudoRequiredHint(user),
  );
}

/** The argv that runs `argv` as root. */
export const asRoot = (privilege: RootPrivilege, argv: readonly string[]): string[] =>
  privilege === 'root' ? [...argv] : ['sudo', '-n', '--', ...argv];
