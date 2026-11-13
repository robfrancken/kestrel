import { flushPromises, mount } from '@vue/test-utils';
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

  const detailed = (props: { label: string; help?: string; detailsLabel?: string }) =>
    mount(CommonSettingRow, {
      props: { detailsLabel: 'Details', ...props },
      attrs: { 'data-testid': 'settings.setting.updates.autoCheck' },
      slots: {
        default: (slot: SlotProps) => h('input', { 'aria-describedby': slot.describedBy }),
        details: () => h('p', { class: 'more' }, 'Flatpak never checks.'),
      },
      attachTo: document.body,
    });

  it('ends the label line with a Details toggle, so a closed row reserves no line for its details', () => {
    const wrapper = detailed({ label: 'Check for updates', help: 'Looks for a new version now and then.' });
    const help = wrapper.get('[data-slot="setting-row-help"]');
    const toggle = wrapper.get('[data-testid="settings.setting.updates.autoCheck.details.toggle"]');
    expect(toggle.element.tagName).toBe('BUTTON');
    expect(toggle.attributes('type')).toBe('button');
    expect(toggle.text()).toBe('Details');
    expect(toggle.attributes('aria-expanded')).toBe('false');
    // The toggle follows the label on its line, which never wraps, not on a line of its own.
    const label = wrapper.get('label');
    expect(label.element.nextElementSibling).toBe(toggle.element);
    expect(label.element.parentElement).toBe(toggle.element.parentElement);
    expect(help.text()).toBe('Looks for a new version now and then.');
    // Closed details render nothing and take no space.
    expect(wrapper.get('[data-slot="setting-row-details"]').attributes('hidden')).toBeDefined();
    expect(wrapper.text()).not.toContain('Flatpak');
    wrapper.unmount();
  });

  it('describes the control with the help sentence alone, not the toggle', () => {
    const wrapper = detailed({ label: 'Check for updates', help: 'Looks for a new version now and then.' });
    const described = wrapper.get('input').attributes('aria-describedby');
    expect(document.getElementById(described ?? '')?.textContent?.trim()).toBe(
      'Looks for a new version now and then.',
    );
    wrapper.unmount();
  });

  it('opens the details under the help, beside the control rather than in it', async () => {
    const wrapper = detailed({ label: 'Check for updates', help: 'Looks for a new version now and then.' });
    const toggle = wrapper.get('[data-testid="settings.setting.updates.autoCheck.details.toggle"]');
    await toggle.trigger('click');
    await flushPromises();
    expect(toggle.attributes('aria-expanded')).toBe('true');
    const details = wrapper.get('[data-testid="settings.setting.updates.autoCheck.details"]');
    expect(details.attributes('data-slot')).toBe('setting-row-details');
    expect(details.text()).toBe('Flatpak never checks.');
    expect(toggle.attributes('aria-controls')).toBe(details.attributes('id'));
    expect(wrapper.get('[data-slot="setting-row-control"]').find('.more').exists()).toBe(false);
    expect(details.attributes('hidden')).toBeUndefined();
    await toggle.trigger('click');
    await flushPromises();
    expect(wrapper.text()).not.toContain('Flatpak');
    wrapper.unmount();
  });

  it('has no toggle without details', () => {
    expect(row({ label: 'x', help: 'One sentence.' }).find('button').exists()).toBe(false);
  });

  it('reveals the toggle only while the row is hovered or holds the focus, or while it is open', () => {
    const wrapper = detailed({ label: 'Update channel', help: 'Beta gets new versions sooner.' });
    expect(wrapper.classes()).toContain('group/setting');
    const toggle = wrapper.get('[data-testid="settings.setting.updates.autoCheck.details.toggle"]');
    // Faded rather than hidden, so Tab still reaches it, and tabbing into the row shows it.
    expect(toggle.classes()).toEqual(
      expect.arrayContaining([
        'opacity-0',
        'group-hover/setting:opacity-100',
        'group-focus-within/setting:opacity-100',
        'data-[state=open]:opacity-100',
      ]),
    );
    expect(toggle.classes()).not.toEqual(expect.arrayContaining(['hidden', 'invisible']));
    expect(toggle.attributes('tabindex')).toBeUndefined();
    wrapper.unmount();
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

  // Settings v2 (UI design pass §1b): a row may lead with a 30px grey icon tile.
  it('leads with what the lead slot holds, before the label', () => {
    const row = mount(CommonSettingRow, {
      props: { label: 'Reopen my tabs' },
      slots: { lead: () => h('span', { class: 'probe' }, 'tile') },
    });
    const lead = row.get('[data-slot="setting-row-lead"]');
    expect(lead.find('.probe').exists()).toBe(true);
    expect(
      lead.element.compareDocumentPosition(row.get('label').element) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      mount(CommonSettingRow, { props: { label: 'x' } })
        .find('[data-slot="setting-row-lead"]')
        .exists(),
    ).toBe(false);
  });
});
