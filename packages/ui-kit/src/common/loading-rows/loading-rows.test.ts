import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

import { CommonLoadingRows } from '.';

// UI design pass, board "Loading and waiting" (UI-14): a list that is loading shows its rows' shape, not a spinner;
// after 3 seconds a line says what it's waiting for.

describe('CommonLoadingRows', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('shows the rows’ shape, busy and named, with no spinner', () => {
    const rows = mount(CommonLoadingRows, { props: { label: 'Loading databases', rows: 4 } });
    expect(rows.findAll('[data-slot="loading-row"]')).toHaveLength(4);
    // v2 (board PatLoading): each row has a tile's shape.
    const tiles = rows.findAll('[data-loading-row-tile]');
    expect(tiles).toHaveLength(4);
    // Still a skeleton, so the no-pulse rule (styles.css) applies to it.
    expect(tiles.every((tile) => tile.attributes('data-slot') === 'skeleton')).toBe(true);
    expect(rows.attributes('aria-busy')).toBe('true');
    expect(rows.attributes('aria-label')).toBe('Loading databases');
    expect(rows.find('[data-slot="spinner"]').exists()).toBe(false);
  });

  it('says what it is waiting for after 3 seconds, and not before', async () => {
    const rows = mount(CommonLoadingRows, {
      props: { label: 'Loading tables', waitingFor: 'Still asking staging-shop for its tables…' },
    });
    vi.advanceTimersByTime(2999);
    await nextTick();
    expect(rows.find('[data-slot="loading-rows-waiting"]').exists()).toBe(false);
    vi.advanceTimersByTime(1);
    await nextTick();
    expect(rows.get('[data-slot="loading-rows-waiting"]').text()).toBe(
      'Still asking staging-shop for its tables…',
    );
  });

  it('says nothing late when it has nothing to say, and stops its timer when it goes', async () => {
    const quiet = mount(CommonLoadingRows, { props: { label: 'Loading' } });
    vi.advanceTimersByTime(5000);
    await nextTick();
    expect(quiet.find('[data-slot="loading-rows-waiting"]').exists()).toBe(false);
    const gone = mount(CommonLoadingRows, { props: { label: 'Loading', waitingFor: 'x' } });
    gone.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
