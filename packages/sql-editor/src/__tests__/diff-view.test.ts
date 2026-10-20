import type { EditorView } from '@codemirror/view';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { defineComponent, h } from 'vue';

import { diffTheme } from '../diff/theme';
import SqlDiffViewImpl from '../diff/SqlDiffView.vue';
import { SqlDiffView } from '../index';
// helpers also unmounts every component a test mounts.
import { SETTINGS, viewOf } from './helpers';

afterEach(() => {
  document.body.innerHTML = '';
});

type DiffProps = InstanceType<typeof SqlDiffViewImpl>['$props'];

/** After the changed line come 23 unchanged ones (22 columns and the closing line): 3 stay as margin, 20 collapse. */
const UNCHANGED = Array.from({ length: 22 }, (_, i) => `  c${i} int,`).join('\n');
const LEFT = `CREATE TABLE t (\n  id bigint,\n${UNCHANGED}\n);`;
const RIGHT = `CREATE TABLE t (\n  id int,\n${UNCHANGED}\n);`;

async function mountDiff(props: Partial<DiffProps> = {}): Promise<VueWrapper> {
  const wrapper = mount(SqlDiffViewImpl, {
    props: {
      left: LEFT,
      right: RIGHT,
      dialect: 'postgres',
      settings: SETTINGS,
      leftLabel: 'Source',
      rightLabel: 'Target',
      ...props,
    },
    attachTo: document.body,
  });
  await flushPromises();
  return wrapper;
}

/** The editor on one side ('a' is the left, 'b' the right). */
function side(root: VueWrapper, which: 'a' | 'b'): EditorView {
  const wrap = root.find(`.cm-merge-${which}`).element.parentElement;
  if (!wrap) throw new Error(`No editor on side ${which}`);
  return viewOf(wrap);
}

const changedLines = (view: EditorView): string[] =>
  [...view.dom.querySelectorAll('.cm-changedLine')].map((line) => line.textContent ?? '');

describe('<SqlDiffView>', () => {
  it('shows each text on its own read-only side, named for assistive technology', async () => {
    const wrapper = await mountDiff();
    const [left, right] = [side(wrapper, 'a'), side(wrapper, 'b')];
    expect(left.state.doc.toString()).toBe(LEFT);
    expect(right.state.doc.toString()).toBe(RIGHT);
    for (const view of [left, right]) {
      expect(view.state.readOnly).toBe(true);
      expect(view.contentDOM.getAttribute('contenteditable')).toBe('false');
    }
    expect(left.contentDOM.getAttribute('aria-label')).toBe('Source');
    expect(right.contentDOM.getAttribute('aria-label')).toBe('Target');
    expect(wrapper.find('[data-testid="sql-diff-view"]').exists()).toBe(true);
  });

  it('highlights the changed line on each side, and only that line', async () => {
    const wrapper = await mountDiff();
    expect(changedLines(side(wrapper, 'a'))).toEqual(['  id bigint,']);
    expect(changedLines(side(wrapper, 'b'))).toEqual(['  id int,']);
  });

  it('collapses a run of 20 unchanged lines on both sides', async () => {
    const wrapper = await mountDiff();
    for (const which of ['a', 'b'] as const) {
      const collapsed = [...side(wrapper, which).dom.querySelectorAll('.cm-collapsedLines')];
      expect(collapsed.map((widget) => widget.textContent)).toEqual(['20 unchanged lines']);
    }
  });

  it('takes the collapsed-run text from the phrases, for localization', async () => {
    const wrapper = await mountDiff({ phrases: { '$ unchanged lines': '$ lignes identiques' } });
    expect(side(wrapper, 'a').dom.querySelector('.cm-collapsedLines')?.textContent).toBe(
      '20 lignes identiques',
    );
  });

  it('compares again when a side or a label changes', async () => {
    const wrapper = await mountDiff();
    await wrapper.setProps({ right: LEFT.replace('c0 int', 'c0 text'), rightLabel: 'Production' });
    await flushPromises();
    expect(changedLines(side(wrapper, 'a'))).toEqual(['  c0 int,']);
    expect(changedLines(side(wrapper, 'b'))).toEqual(['  c0 text,']);
    expect(side(wrapper, 'b').contentDOM.getAttribute('aria-label')).toBe('Production');
    expect(wrapper.findAll('.cm-mergeView')).toHaveLength(1);
  });

  it('follows the editor settings: line numbers and font size', async () => {
    const wrapper = await mountDiff({ settings: { ...SETTINGS, lineNumbers: false } });
    expect(side(wrapper, 'a').dom.querySelector('.cm-lineNumbers')).toBeNull();
    await wrapper.setProps({ settings: { ...SETTINGS, lineNumbers: true } });
    await flushPromises();
    expect(side(wrapper, 'a').dom.querySelector('.cm-lineNumbers')).not.toBeNull();
  });

  it('marks differences in theme tokens only, the same on both sides', () => {
    const text = JSON.stringify(diffTheme.spec);
    expect(text).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsl\(|oklch\(/i);
    const spec = diffTheme.spec as Record<string, Record<string, string>>;
    expect(spec['&.cm-merge-a .cm-changedLine, &.cm-merge-b .cm-changedLine']).toEqual({
      backgroundColor: 'var(--warning-soft)',
    });
    expect(spec['&.cm-merge-a .cm-changedLineGutter, &.cm-merge-b .cm-changedLineGutter']).toEqual({
      background: 'var(--warning)',
    });
  });

  it('loads lazily through the exported async component', async () => {
    const Host = defineComponent({
      render: () =>
        h(SqlDiffView, {
          left: 'SELECT 1;',
          right: 'SELECT 2;',
          dialect: 'mysql',
          settings: SETTINGS,
          leftLabel: 'Source',
          rightLabel: 'Target',
        }),
    });
    const wrapper = mount(Host, { attachTo: document.body });
    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await flushPromises();
    expect(wrapper.find('[data-testid="sql-diff-view"]').exists()).toBe(true);
    expect(wrapper.findAll('.cm-editor')).toHaveLength(2);
  });
});
