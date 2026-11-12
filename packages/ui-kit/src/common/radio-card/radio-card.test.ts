import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { defineComponent, h, shallowRef } from 'vue';

import { CommonRadioCard, CommonRadioCardGroup } from '.';

// UI design pass (boards ComTarget, OutBranch, AirFinish): a choice as a card, the radio, a title and one sentence.
// The whole card is the radio's label, the sentence describes it, and the group is a reka-ui radio group, so the
// arrows move between the cards.

const mounted: { unmount: () => void }[] = [];
afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount();
});

async function group(initial: string, disabled: string | null = null) {
  const value = shallowRef(initial);
  const wrapper = mount(
    defineComponent({
      setup: () => () =>
        h(
          CommonRadioCardGroup,
          {
            modelValue: value.value,
            'onUpdate:modelValue': (next: unknown) => (value.value = String(next)),
            'aria-label': 'Where it runs',
          },
          () =>
            ['local', 'staging', 'production'].map((id) =>
              h(
                CommonRadioCard,
                { key: id, value: id, disabled: id === disabled, 'data-testid': `demo.${id}` },
                { title: () => `Title ${id}`, default: () => `Sentence ${id}` },
              ),
            ),
        ),
    }),
    { attachTo: document.body },
  );
  mounted.push(wrapper);
  // reka-ui's roving focus collects its items after mount.
  await flushPromises();
  return { wrapper, value };
}

const radio = (id: string): HTMLElement => document.querySelector(`[data-testid="demo.${id}"]`)!;

describe('CommonRadioCard', () => {
  it('puts the test id and aria attributes on the radio, and makes the whole card its label', async () => {
    await group('local');
    const local = radio('local');
    expect(local.getAttribute('role')).toBe('radio');
    expect(local.getAttribute('aria-checked')).toBe('true');
    const label = local.closest('label')!;
    expect(label.getAttribute('for')).toBe(local.id);
    expect(label.textContent).toContain('Title local');
  });

  it('describes the radio with its sentence, which takes the test id plus .help', async () => {
    await group('local');
    const help = document.querySelector('[data-testid="demo.staging.help"]')!;
    expect(help.textContent).toBe('Sentence staging');
    expect(radio('staging').getAttribute('aria-describedby')).toBe(help.id);
  });

  it('chooses its value when the card is clicked', async () => {
    const { value } = await group('local');
    (document.querySelector('[data-testid="demo.staging.help"]') as HTMLElement).click();
    await flushPromises();
    expect(value.value).toBe('staging');
    expect(radio('staging').getAttribute('aria-checked')).toBe('true');
  });

  it('moves between the cards with the arrows, past a disabled one', async () => {
    const { value } = await group('local', 'staging');
    radio('local').focus();
    radio('local').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    await flushPromises();
    expect(document.activeElement).toBe(radio('production'));
    expect(value.value).toBe('production');
  });

  it('a disabled card is not chosen by a click', async () => {
    const { value } = await group('local', 'staging');
    expect(radio('staging').hasAttribute('disabled')).toBe(true);
    radio('staging').closest('label')!.click();
    await flushPromises();
    expect(value.value).toBe('local');
  });
});

describe('CommonRadioCardGroup', () => {
  it('is a labelled radio group that holds other content beside its cards', () => {
    const wrapper = mount(CommonRadioCardGroup, {
      props: { modelValue: 'a' },
      attrs: { 'aria-label': 'Database', 'data-testid': 'demo.group' },
      slots: { default: () => [h(CommonRadioCard, { value: 'a' }, { title: () => 'A' }), h('p', 'More…')] },
    });
    mounted.push(wrapper);
    const root = wrapper.get('[data-testid="demo.group"]');
    expect(root.attributes('role')).toBe('radiogroup');
    expect(root.attributes('aria-label')).toBe('Database');
    expect(root.text()).toContain('More…');
  });
});
