import type { TimelineEvent } from '@suite/contracts';
import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { createI18n } from 'vue-i18n';

import ActivityRow from '../components/ActivityRow.vue';

// Who did an event, on Home's Activity and the Project page (the hunt of 2026-11-17): an agent by its initials, and
// you by a person icon, since the timeline holds no name of yours; never "YO", cut from the word "You".

const event = (actor: TimelineEvent['actor']): TimelineEvent => ({
  id: 'tl_1',
  projectId: 'p1',
  environmentKey: null,
  applet: 'database',
  kind: 'codeRun',
  outcome: 'ok',
  summary: 'Ran a query',
  targetRef: null,
  actor,
  rung: null,
  rungSource: null,
  at: '2026-11-17T10:00:00.000Z',
  link: null,
  data: {},
});

const row = (actor: TimelineEvent['actor']) =>
  mount(ActivityRow, {
    props: { event: event(actor), environment: null, now: new Date('2026-11-17T10:05:00.000Z') },
    global: {
      plugins: [createI18n({ legacy: false, locale: 'en', missingWarn: false, fallbackWarn: false })],
    },
  });

describe('ActivityRow', () => {
  it('shows an agent by its initials', () => {
    const avatar = row({ kind: 'agent', name: 'Claude Code' }).get(
      '[data-testid="projects.activity.avatar"]',
    );
    expect(avatar.text()).toBe('CC');
    expect(avatar.find('[data-testid="projects.activity.avatar.person"]').exists()).toBe(false);
  });

  it('shows you by a person icon, never letters cut from a word', () => {
    const avatar = row({ kind: 'user' }).get('[data-testid="projects.activity.avatar"]');
    expect(avatar.find('[data-testid="projects.activity.avatar.person"]').exists()).toBe(true);
    expect(avatar.text()).toBe('');
  });
});
