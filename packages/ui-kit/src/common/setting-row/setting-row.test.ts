import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { h } from 'vue';

import { CommonSettingRow } from '.';

// UI design pass (UI-1b): a setting is a label, one optional sentence of help, and its control on the right. The
// label names the control, and the help describes it, through the ids the row hands its control slot.

interface SlotProps {
  id: string;
  labelId: string;
  describedBy: string | undefined;
}

const row = (props: { label: string; help?: string; id?: string }) =>
  mount(CommonSettingRow, {
    props,
    slots: {
      default: (slot: SlotProps) =>
        h('input', { type: 'checkbox', id: slot.id, 'aria-describedby': slot.describedBy }),
    },
  });

describe('CommonSettingRow', () => {
  it('links its label to the control', () => {
    const wrapper = row({ label: 'Confirm before closing a tab' });
    const label = wrapper.get('label');
    const input = wrapper.get('input');
    expect(label.text()).toBe('Confirm before closing a tab');
    expect(input.attributes('id')).toMatch(/\S/);
    expect(label.attributes('for')).toBe(input.attributes('id'));
  });

  it('takes the control id it is given', () => {
    const wrapper = row({ label: 'Theme', id: 'settings-theme' });
    expect(wrapper.get('label').attributes('for')).toBe('settings-theme');
    expect(wrapper.get('input').attributes('id')).toBe('settings-theme');
  });

  it('describes the control with its help sentence, and has none without one', () => {
    const helped = row({ label: 'Rows per page', help: 'How many rows a table loads at a time.' });
    const help = helped.get('[data-slot="setting-row-help"]');
    expect(help.text()).toBe('How many rows a table loads at a time.');
    expect(helped.get('input').attributes('aria-describedby')).toBe(help.attributes('id'));
    const bare = row({ label: 'Rows per page' });
    expect(bare.find('[data-slot="setting-row-help"]').exists()).toBe(false);
    expect(bare.get('input').attributes('aria-describedby')).toBeUndefined();
  });

  it('hands controls that are not labelable the label id, for aria-labelledby', () => {
    const wrapper = mount(CommonSettingRow, {
      props: { label: 'Density' },
      slots: {
        default: (slot: SlotProps) => h('div', { role: 'radiogroup', 'aria-labelledby': slot.labelId }),
      },
    });
    expect(wrapper.get('[role="radiogroup"]').attributes('aria-labelledby')).toBe(
      wrapper.get('label').attributes('id'),
    );
  });

  it('separates rows with a hairline, not a box', () => {
    const wrapper = row({ label: 'x' });
    expect(wrapper.classes()).toEqual(
      expect.arrayContaining(['border-b', 'border-line-faint', 'last:border-b-0']),
    );
  });

  it('stacks a wide control under its label', () => {
    const wrapper = mount(CommonSettingRow, {
      props: { label: 'Tool paths', stacked: true },
      slots: { default: () => h('div', { class: 'editor' }) },
    });
    expect(wrapper.attributes('data-stacked')).toBe('true');
    expect(row({ label: 'x' }).attributes('data-stacked')).toBeUndefined();
  });

  it('shows details under the help, beside the control rather than in it', () => {
    const wrapper = mount(CommonSettingRow, {
      props: { label: 'Check for updates', help: 'Looks for a new version now and then.' },
      slots: { default: () => h('input'), details: () => h('p', { class: 'more' }, 'Flatpak never checks.') },
    });
    const help = wrapper.get('[data-slot="setting-row-help"]');
    const details = wrapper.get('[data-slot="setting-row-details"]');
    expect(details.text()).toBe('Flatpak never checks.');
    expect(help.element.parentElement).toBe(details.element.parentElement);
    expect(wrapper.get('[data-slot="setting-row-control"]').find('.more').exists()).toBe(false);
    expect(row({ label: 'x' }).find('[data-slot="setting-row-details"]').exists()).toBe(false);
  });

  it('reveals the details only while the row is hovered or holds the focus, or while they are open', () => {
    const wrapper = mount(CommonSettingRow, {
      props: { label: 'Update channel', help: 'Beta gets new versions sooner.' },
      slots: {
        default: () => h('select'),
        details: () => h('button', { type: 'button', 'data-state': 'closed' }, 'Details'),
      },
    });
    expect(wrapper.classes()).toContain('group/setting');
    const details = wrapper.get('[data-slot="setting-row-details"]');
    // Faded rather than hidden, so Tab still reaches the toggle, and tabbing into the row shows it.
    expect(details.classes()).toEqual(
      expect.arrayContaining([
        'opacity-0',
        'group-hover/setting:opacity-100',
        'group-focus-within/setting:opacity-100',
        'has-[[data-state=open]]:opacity-100',
      ]),
    );
    expect(details.classes()).not.toEqual(expect.arrayContaining(['hidden', 'invisible']));
    expect(details.get('button').attributes('tabindex')).toBeUndefined();
  });

  it('shows a message under the row, across its width', () => {
    const wrapper = mount(CommonSettingRow, {
      props: { label: 'Rows per page' },
      slots: { default: () => h('input'), message: () => h('p', { role: 'alert' }, 'Too many') },
    });
    const message = wrapper.get('[role="alert"]');
    expect(message.text()).toBe('Too many');
    expect(wrapper.get('[data-slot="setting-row-control"]').find('[role="alert"]').exists()).toBe(false);
  });
});
