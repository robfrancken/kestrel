import { SETTING_KEYS, type SettingKey, type Settings } from '@suite/contracts';

import { defineHandlers, type HandlerContext } from '../server/handlers';

// settings.* (spec 02 §5.3, §11). Every change is broadcast to every window as settings.changed.

function changed({ services }: HandlerContext, settings: Settings, keys: SettingKey[]): Settings {
  services.events.broadcast('settings.changed', { settings, keys });
  return settings;
}

export default defineHandlers({
  'settings.get': (_params, { services }) => services.store.settings.get(),
  'settings.set': ({ key, value }, ctx) => changed(ctx, ctx.services.store.settings.set(key, value), [key]),
  'settings.reset': ({ keys }, ctx) =>
    changed(ctx, ctx.services.store.settings.reset(keys), keys ?? [...SETTING_KEYS]),
});
