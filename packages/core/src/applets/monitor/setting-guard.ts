import type { SettingGuard } from '#core/server/setting-guards';
import { settingsChanging } from './vulns/feeds';

// Monitor applet design §4.15 (WP 16.11): it refuses nothing. A change to the vulnerability data setting, or to how
// OSV is reached, moves the feed's egress rule with it at once, so a feed turned off has no rule left in the gate
// before the setting is written. (A request checks the setting itself as well: nothing is sent while it is off.)
const syncFeedRules: SettingGuard = (store, change) => {
  if (change['monitor.vulnerabilityData'] === undefined && change['monitor.vulns.source'] === undefined) return;
  settingsChanging(store, { ...store.settings.get(), ...change });
};

export default syncFeedRules;
