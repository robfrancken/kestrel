import type { TimelineEvent } from '@suite/contracts';
import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { createI18n } from 'vue-i18n';

import ActivityRow from '../components/ActivityRow.vue';
import en from '../locales/en.json';

// Who did an event, on Home's Activity and the Project page (the hunt of 2026-11-17): an agent by its name, and you as
// "You", since the timeline holds no name of yours; never "YO", cut from the word "You". Calm-UI pass 19: in words in
// the row's one quiet line, with no avatar.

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
      plugins: [
        createI18n({
          legacy: false,
          locale: 'en',
          messages: { en },
          missingWarn: false,
          fallbackWarn: false,
        }),
      ],
    },
  });

describe('ActivityRow', () => {
  it('names an agent in words, with no avatar', () => {
    const wrapper = row({ kind: 'agent', name: 'Claude Code' });
    expect(wrapper.get('[data-testid="projects.activity.actor"]').text()).toBe('Agent Claude Code');
    expect(wrapper.find('[data-slot="avatar"]').exists()).toBe(false);
  });

  it('says You for you, never letters cut from a word', () => {
    expect(row({ kind: 'user' }).get('[data-testid="projects.activity.actor"]').text()).toBe('You');
  });
});
