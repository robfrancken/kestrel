import {
  defaultSettings,
  parseSettingValue,
  SETTING_KEYS,
  type SettingKey,
  type Settings,
} from '@suite/contracts';

import { defineHandlers, type HandlerContext } from '../server/handlers';
import { guardSettings } from '../server/setting-guards';

// settings.* (spec 02 §5.3, §11). Every change is broadcast to every window as settings.changed. An applet's guard
// can refuse a change first (server/setting-guards.ts), once the value parses: an invalid one reports the schema error.

function changed({ services }: HandlerContext, settings: Settings, keys: SettingKey[]): Settings {
  services.events.broadcast('settings.changed', { settings, keys });
  return settings;
}

export default defineHandlers({
  'settings.get': (_params, { services }) => services.store.settings.get(),
  'settings.set': ({ key, value }, ctx) => {
    const parsed = parseSettingValue(key, value);
    guardSettings(ctx.services.store, { [key]: parsed });
    return changed(ctx, ctx.services.store.settings.set(key, parsed), [key]);
  },
  'settings.reset': ({ keys }, ctx) => {
    const defaults = defaultSettings();
    guardSettings(
      ctx.services.store,
      Object.fromEntries((keys ?? SETTING_KEYS).map((key) => [key, defaults[key]])),
    );
    return changed(ctx, ctx.services.store.settings.reset(keys), keys ?? [...SETTING_KEYS]);
  },
});
