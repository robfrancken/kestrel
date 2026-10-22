import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';

import { createActivityTab, DEFAULT_PAYLOAD, type ActivityTabDeps } from '../composables/tab';

// ACT-3 with split panes (WP 5.14, plan §2.4): auto-refresh follows whether the tab is on screen (`tabs.visible`),
// not whether it is the active tab, so an activity tab beside a query keeps refreshing while the query has focus.

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function setup() {
  const visible = ref(true);
  const activeTab = ref('activity-tab');
  const list = vi.fn(() => Promise.resolve({ items: [], total: 0, truncated: false }));
  const ctx = {
    core: { activity: { list, status: vi.fn(() => Promise.resolve({})) } },
    context: {
      get: (key: string) => (key === 'tab.id' ? activeTab.value : key === 'applet.id' ? 'database' : null),
    },
    tabs: { visible: (tabId: string) => tabId === 'activity-tab' && visible.value, update: vi.fn() },
  } as unknown as ActivityTabDeps['ctx'];
  const tab = createActivityTab({
    ctx,
    tabId: 'activity-tab',
    connectionId: 'c1',
    payload: { ...DEFAULT_PAYLOAD, refreshSeconds: 2 },
  });
  return { tab, list, visible, activeTab };
}

describe('server activity on screen in a pane without focus', () => {
  it('keeps refreshing while visible, stops while hidden, and refreshes at once on return', async () => {
    const { tab, list, visible, activeTab } = setup();
    await tab.refresh();
    // The query in the other pane takes focus: the activity tab stays on screen.
    activeTab.value = 'query-tab';
    await nextTick();
    const first = list.mock.calls.length;
    await vi.advanceTimersByTimeAsync(4_500);
    expect(list.mock.calls.length).toBeGreaterThanOrEqual(first + 2);

    visible.value = false;
    await nextTick();
    const hidden = list.mock.calls.length;
    await vi.advanceTimersByTimeAsync(6_000);
    expect(list.mock.calls.length).toBe(hidden);

    visible.value = true;
    await nextTick();
    await vi.advanceTimersByTimeAsync(10);
    expect(list.mock.calls.length).toBeGreaterThan(hidden);
    tab.dispose();
  });
});
