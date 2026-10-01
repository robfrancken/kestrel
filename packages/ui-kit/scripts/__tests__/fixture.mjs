import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * A miniature ui-kit with one shadcn-style component family covering every case the generator handles:
 * a typed SFC (local interface, types from a plain <script> block and from index.ts, emits, typed slots),
 * an SFC with runtime props (render-function fallback), a library re-export, and each kind of helper.
 * @returns {string} the fixture's package root
 */
export function createFixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ui-kit-fixture-'));
  const widget = path.join(root, 'src', 'ui', 'widget');
  mkdirSync(widget, { recursive: true });
  mkdirSync(path.join(root, 'src', 'lib'), { recursive: true });
  writeFileSync(
    path.join(root, 'src', 'lib', 'utils.ts'),
    'export const cn = (...c: string[]) => c.join(" ");\n',
  );
  writeFileSync(
    path.join(widget, 'index.ts'),
    [
      "export { default as Widget } from './Widget.vue';",
      "export { default as WidgetItem } from './WidgetItem.vue';",
      "export { DropdownMenuPortal as WidgetPortal } from 'reka-ui';",
      "export { useWidget } from './useWidget';",
      "export { WIDGET_KEY } from './keys';",
      "export const widgetVariants = (size: 'sm' | 'lg') => size;",
      "export type WidgetVariants = { size?: 'sm' | 'lg' };",
      '',
    ].join('\n'),
  );
  writeFileSync(
    path.join(widget, 'Widget.vue'),
    [
      '<script lang="ts">',
      "import type { HTMLAttributes } from 'vue';",
      '</script>',
      '',
      '<script setup lang="ts">',
      "import type { WidgetVariants } from '.';",
      '',
      'interface Props {',
      "  size?: WidgetVariants['size'];",
      "  class?: HTMLAttributes['class'];",
      '}',
      '',
      "withDefaults(defineProps<Props>(), { size: 'sm' });",
      'defineEmits<{ change: [value: string] }>();',
      'defineSlots<{ default: (props: { open: boolean }) => unknown }>();',
      '</script>',
      '',
      '<template><div><slot :open="true" /></div></template>',
      '',
    ].join('\n'),
  );
  writeFileSync(
    path.join(widget, 'WidgetItem.vue'),
    '<script setup lang="ts">\ndefineProps({ label: String });\n</script>\n\n<template><span /></template>\n',
  );
  return root;
}
