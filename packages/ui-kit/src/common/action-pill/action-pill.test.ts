import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import { CommonActionPill } from '.';

// UI design pass §1b: a floating pill with an amber icon, a count, Undo and a main button.

describe('CommonActionPill', () => {
  it('says what waits, offers Undo and the main button, and reports each', async () => {
    const pill = mount(CommonActionPill, {
      props: { actionLabel: 'Review', undoLabel: 'Undo' },
      attrs: { 'data-testid': 'grid.pending' },
      slots: { default: () => '3 unsaved changes' },
    });
    expect(pill.attributes('role')).toBe('status');
    expect(pill.attributes('data-testid')).toBe('grid.pending');
    expect(pill.get('[data-slot="action-pill-text"]').text()).toBe('3 unsaved changes');
    await pill.get('[data-testid="grid.pending.undo"]').trigger('click');
    await pill.get('[data-testid="grid.pending.action"]').trigger('click');
    expect(pill.emitted('undo')).toHaveLength(1);
    expect(pill.emitted('action')).toHaveLength(1);
    expect(pill.get('[data-testid="grid.pending.action"]').text()).toBe('Review');
  });

  // At 80% the Undo's text fell under 4.5 on the primary fill in seven themes (axe, dev run 2026-11-14); it stays the
  // quiet one by having no fill of its own.
  it('draws Undo in the full primary-foreground', () => {
    const pill = mount(CommonActionPill, {
      props: { actionLabel: 'Review', undoLabel: 'Undo' },
      attrs: { 'data-testid': 'p' },
    });
    const classes = pill.get('[data-testid="p.undo"]').classes();
    expect(classes).toContain('text-primary-foreground');
    expect(classes.filter((name) => name.startsWith('text-primary-foreground/'))).toEqual([]);
  });

  it('leaves out Undo without its label', () => {
    const pill = mount(CommonActionPill, { props: { actionLabel: 'Save' }, attrs: { 'data-testid': 'env' } });
    expect(pill.find('[data-testid="env.undo"]').exists()).toBe(false);
    expect(pill.find('[data-testid="env.action"]').exists()).toBe(true);
  });
});
