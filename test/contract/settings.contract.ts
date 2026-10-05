import { defaultSettings } from '@freetable/contracts';
import { expect } from 'vitest';

import { contract, nextEvent } from './_harness';

// settings.* and the settings.changed event (spec 02 §5.3, §11). Owner: WP 1.7, which removes the mockOnly marks
// when the core's settings handlers land.

const WP = '1.7';

contract('settings', ({ test }) => {
  test(
    'starts with every setting at its default',
    async ({ core }) => {
      expect(await core.settings.get()).toEqual(defaultSettings());
    },
    { mockOnly: WP },
  );

  test(
    'sets a valid value, returns every setting, and keeps it',
    async ({ core }) => {
      const after = await core.settings.set({ key: 'editor.fontSize', value: 16 });
      expect(after).toEqual({ ...defaultSettings(), 'editor.fontSize': 16 });
      expect((await core.settings.get())['editor.fontSize']).toBe(16);
    },
    { mockOnly: WP },
  );

  test(
    'broadcasts settings.changed to every window',
    async ({ core, openWindow }) => {
      const other = openWindow('other');
      await other.ready;
      const seen = nextEvent(other, 'settings.changed');
      await core.settings.set({ key: 'grid.nullText', value: '∅' });
      expect(await seen).toMatchObject({ keys: ['grid.nullText'], settings: { 'grid.nullText': '∅' } });
    },
    { mockOnly: WP },
  );

  test(
    'rejects a value outside the setting’s schema, and changes nothing',
    async ({ core }) => {
      await expect(core.settings.set({ key: 'editor.fontSize', value: 99 })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
      await expect(core.settings.set({ key: 'appearance.theme', value: 'purple' })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
      expect(await core.settings.get()).toEqual(defaultSettings());
    },
    { mockOnly: WP },
  );

  test('rejects an unknown key as invalid params', async ({ core }) => {
    await expect(core.settings.set({ key: 'no.such.setting' as never, value: 1 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  test(
    'resets the given keys, or all of them',
    async ({ core }) => {
      await core.settings.set({ key: 'editor.fontSize', value: 16 });
      await core.settings.set({ key: 'grid.nullText', value: '∅' });
      const some = await core.settings.reset({ keys: ['editor.fontSize'] });
      expect(some).toMatchObject({ 'editor.fontSize': 13, 'grid.nullText': '∅' });
      const seen = nextEvent(core, 'settings.changed');
      expect(await core.settings.reset({})).toEqual(defaultSettings());
      expect((await seen).keys.length).toBeGreaterThan(1);
    },
    { mockOnly: WP },
  );
});
