import type { AreaModules } from '../area';
import { firewall } from './firewall';
import { keepLive } from './keep-live';

// The change-set areas (deploy Phase 2 plan §3.4): each PR that builds one adds its module here. Until then, a
// change set for it is UNSUPPORTED.

export const AREAS: AreaModules = { firewall, keepLive };
