import type { AreaModules } from '../area';
import { backup } from './backup';
import { cron } from './cron';
import { firewall } from './firewall';
import { heartbeat } from './heartbeat';
import { keepLive } from './keep-live';
import { monitorAccess } from './monitor-access';
import { monitorWatcher } from './monitor-watcher';
import { php } from './php';
import { provision } from './provision';
import { reboot } from './reboot';
import { restart } from './restart';
import { services } from './services';
import { site } from './site';
import { tls } from './tls';
import { updates } from './updates';
import { workers } from './workers';

// The change-set areas (deploy Phase 2 plan §3.4): each PR that builds one adds its module here. Until then, a
// change set for it is UNSUPPORTED.

export const AREAS: AreaModules = {
  keepLive,
  site,
  php,
  tls,
  service: services,
  workers,
  cron,
  firewall,
  provision,
  backup,
  heartbeat,
  monitorAccess,
  // A server's upkeep (monitor applet design §4.9): {applet.monitor} plans these through servers/changes.ts, and its
  // watcher (§4.10).
  updates,
  reboot,
  restart,
  monitorWatcher,
};
