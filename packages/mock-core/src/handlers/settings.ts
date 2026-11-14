import { defaultSettings, parseSettingValue, SETTING_KEYS, type SettingKey } from '@suite/contracts';

import { defineMockHandlers } from '../runtime/define';
import { guardSettings } from '../runtime/setting-guards';
import type { MockState } from '../runtime/state';

function changed(mock: MockState, keys: SettingKey[]) {
  mock.persist('settings');
  mock.events.broadcast('settings.changed', { settings: structuredClone(mock.settings), keys });
  return structuredClone(mock.settings);
}

export default defineMockHandlers({
  'settings.get': (_params, { mock }) => structuredClone(mock.settings),
  'settings.set': ({ key, value }, { mock }) => {
    const parsed = parseSettingValue(key, value);
    guardSettings(mock, { [key]: parsed });
    mock.settings = { ...mock.settings, [key]: parsed };
    return changed(mock, [key]);
  },
  'settings.reset': ({ keys }, { mock }) => {
    const defaults = defaultSettings();
    const reset = keys ?? SETTING_KEYS;
    guardSettings(mock, Object.fromEntries(reset.map((key) => [key, defaults[key]])));
    mock.settings =
      keys === undefined
        ? defaults
        : { ...mock.settings, ...Object.fromEntries(reset.map((k) => [k, defaults[k]])) };
    return changed(mock, reset);
  },
});
