import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import UnifiedDiff from '../components/UnifiedDiff.vue';

// WP 15.15a (deploy Phase 2 plan §2 choice 17, §4.1 "14–16 UI"): a change set's diff is the server's own text, so it
// renders as text nodes, never HTML.

describe('UnifiedDiff', () => {
  it('renders markup in a diff as text: no element comes from the diff', () => {
    const hostile = [
      '@@ -1,2 +1,2 @@',
      '-<img src=x onerror="window.pwned=1">',
      '+<script>window.pwned=1</script>',
      ' </pre><b>bold</b>',
    ].join('\n');
    const wrapper = mount(UnifiedDiff, { props: { diff: hostile, label: 'nginx file' } });
    const pre = wrapper.get('[data-testid="deploy.changes.diff"]');
    expect(pre.findAll('img, script, b')).toHaveLength(0);
    expect(pre.text()).toContain('<img src=x onerror="window.pwned=1">');
    expect(pre.text()).toContain('<script>window.pwned=1</script>');
    expect((window as { pwned?: number }).pwned).toBeUndefined();
  });

  it('marks each line by its kind, and names the diff for assistive technology', () => {
    const wrapper = mount(UnifiedDiff, {
      props: { diff: '@@ -1 +1 @@\n-old\n+new\n same', label: 'nginx file' },
    });
    expect(wrapper.findAll('[data-line]').map((line) => line.attributes('data-line'))).toEqual([
      'hunk',
      'remove',
      'add',
      'context',
    ]);
    expect(wrapper.get('[data-testid="deploy.changes.diff"]').attributes('aria-label')).toBe('nginx file');
  });
});
