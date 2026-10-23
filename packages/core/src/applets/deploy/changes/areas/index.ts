import type { AreaModules } from '../area';
import { keepLive } from './keep-live';
import { php } from './php';
import { site } from './site';
import { tls } from './tls';

// The change-set areas (deploy Phase 2 plan §3.4): each PR that builds one adds its module here. Until then, a
// change set for it is UNSUPPORTED.

export const AREAS: AreaModules = { keepLive, site, php, tls };
