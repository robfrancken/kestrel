// @vitest-environment node
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { analyzeSfc, evaluateDefaults, generate, prefixedName, readIndex, wrapperName } from '../wrap.mjs';
import { createFixture } from './fixture.mjs';

/** @type {string[]} */
const fixtures = [];
afterEach(() => {
  for (const dir of fixtures.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const fixture = () => {
  const root = createFixture();
  fixtures.push(root);
  return root;
};

describe('naming (spec 03 §2.2)', () => {
  it('prefixes parts with Common, and names the toaster CommonSonner', () => {
    expect(wrapperName('DialogContent')).toBe('CommonDialogContent');
    expect(wrapperName('Toaster')).toBe('CommonSonner');
  });

  it.each([
    ['buttonVariants', 'value', 'commonButtonVariants'],
    ['useSidebar', 'value', 'useCommonSidebar'],
    ['FORM_ITEM_INJECTION_KEY', 'value', 'COMMON_FORM_ITEM_INJECTION_KEY'],
    ['ButtonVariants', 'type', 'CommonButtonVariants'],
    ['SidebarProps', 'type', 'CommonSidebarProps'],
  ])('prefixes the helper %s', (name, kind, expected) => {
    expect(prefixedName(name, /** @type {'value' | 'type'} */ (kind))).toBe(expected);
  });
});

describe('reading a component family', () => {
  it('finds the SFC parts, library parts and helpers', () => {
    const root = fixture();
    const { parts, helpers } = readIndex(path.join(root, 'src/ui/widget/index.ts'));
    expect(parts.map((part) => [part.name, part.file ? path.basename(part.file) : part.from])).toEqual([
      ['Widget', 'Widget.vue'],
      ['WidgetItem', 'WidgetItem.vue'],
      ['WidgetPortal', 'reka-ui'],
    ]);
    expect(helpers.map((helper) => `${helper.kind}:${helper.name}`)).toEqual([
      'value:useWidget',
      'value:WIDGET_KEY',
      'value:widgetVariants',
      'type:WidgetVariants',
    ]);
  });

  it('copies prop, emit and slot types with the imports and local types they need', () => {
    const root = fixture();
    const info = analyzeSfc(
      path.join(root, 'src/ui/widget/Widget.vue'),
      path.join(root, 'src/common/widget'),
    );
    expect(info).toMatchObject({
      hasProps: true,
      hasEmits: true,
      propsType: 'Props',
      slotNames: ['default'],
    });
    expect(info?.imports).toEqual([
      "import type { HTMLAttributes } from 'vue';",
      "import type { WidgetVariants } from '../../ui/widget';",
    ]);
    expect(info?.localTypes).toEqual([expect.stringMatching(/^interface Props \{/)]);
  });

  it('falls back to a render-function wrapper for runtime prop declarations', () => {
    const root = fixture();
    expect(analyzeSfc(path.join(root, 'src/ui/widget/WidgetItem.vue'), root)).toBeNull();
  });
});

describe('generate', () => {
  it('writes wrappers, a family test and prefixed re-exports', async () => {
    const root = fixture();
    const result = await generate({ root });
    expect(result.written).toEqual(['CommonWidget', 'CommonWidgetItem', 'CommonWidgetPortal']);
    expect(result.fallbacks).toEqual(['CommonWidgetItem', 'CommonWidgetPortal']);
    const common = path.join(root, 'src/common/widget');
    const sfc = readFileSync(path.join(common, 'CommonWidget.vue'), 'utf8');
    expect(sfc).toContain('useForwardPropsEmits(props, emits)');
    expect(sfc).toContain('<template #default="slotProps">');
    expect(existsSync(path.join(common, 'CommonWidgetItem.ts'))).toBe(true);
    const fallback = readFileSync(path.join(common, 'CommonWidgetItem.ts'), 'utf8');
    // A render-function wrapper re-exposes the inner part's API too (WP 0.3 criterion 2).
    expect(fallback).toContain('expose(');
    expect(fallback).toContain('ref: setInner');
    const index = readFileSync(path.join(common, 'index.ts'), 'utf8');
    for (const name of [
      'useCommonWidget',
      'COMMON_WIDGET_KEY',
      'commonWidgetVariants',
      'CommonWidgetVariants',
    ]) {
      expect(index).toContain(`as ${name} }`);
    }
    expect(readFileSync(path.join(common, 'widget.test.ts'), 'utf8')).toContain(
      'expectWrapperForwards(CommonWidget',
    );
    // The fixture has no Prettier config, so generated files use Prettier's default double quotes.
    expect(readFileSync(path.join(root, 'src/common/index.ts'), 'utf8')).toMatch(
      /export \* from ["']\.\/widget["'];/,
    );
  });

  it('is stable: a second run changes nothing', async () => {
    const root = fixture();
    await generate({ root });
    const dir = path.join(root, 'src/common/widget');
    const before = readdirSync(dir).map((file) => readFileSync(path.join(dir, file), 'utf8'));
    await generate({ root });
    expect(readdirSync(dir).map((file) => readFileSync(path.join(dir, file), 'utf8'))).toEqual(before);
  });

  it('never overwrites a wrapper marked "// customized"', async () => {
    const root = fixture();
    await generate({ root });
    const file = path.join(root, 'src/common/widget/CommonWidget.vue');
    const customized = '<script setup lang="ts">\n// customized\n</script>\n';
    writeFileSync(file, customized);
    const result = await generate({ root });
    expect(result.kept).toEqual(['CommonWidget']);
    expect(readFileSync(file, 'utf8')).toBe(customized);
  });
});

describe('evaluateDefaults', () => {
  it('turns the defaults map into test data and rejects non-literal values', () => {
    expect(evaluateDefaults({ props: { size: "'sm'" }, class: 'h-8' })).toEqual({
      props: { size: 'sm' },
      class: 'h-8',
    });
    expect(() => evaluateDefaults({ props: { size: 'compute()' } })).toThrow(/string literals/);
  });
});
