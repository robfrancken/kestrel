<script setup lang="ts">
// Written by hand (UI design pass §1b): a fact as a small grey tag, such as a host, a branch, a SHA, an engine version
// or "read-only". `mono` sets it in the mono face, for paths, hosts and SHAs. An icon before the words is sized for it.
// UI hunt 4 (#4): its words truncate inside the fill, each run of them in a span with min-w-0 and truncate (an icon or
// an element the consumer passes stays as it is), and a cut label shows its full text as the chip's title, unless the
// consumer gave one. A label that fits looks the same.
import { Fragment, h, shallowRef, Text, useAttrs, type FunctionalComponent, type VNode } from 'vue';

import { TEXT_SMALL } from '#ui-kit/lib/variants';

const { mono = false } = defineProps<{ mono?: boolean }>();
const attrs = useAttrs();

const wrap = (nodes: VNode[]): VNode[] =>
  nodes.map((node) => {
    if (node.type === Text && typeof node.children === 'string' && node.children.trim() !== '')
      return h('span', { class: 'min-w-0 truncate', 'data-chip-words': '' }, node.children);
    if (node.type === Fragment && Array.isArray(node.children))
      return h(Fragment, { key: node.key ?? undefined }, wrap(node.children as VNode[]));
    return node;
  });
/**
 * The slot is called in the chip's own render and handed over as `nodes`, a new array each time, so the words follow
 * every new render of the chip. Called inside a prop-less component, they kept their first render (the dev run of
 * 2026-11-18: Home's review row kept "4 pull requests…" once none waited).
 */
const Words: FunctionalComponent<{ nodes: VNode[] }> = (props) => wrap(props.nodes);
Words.props = ['nodes'];

/** The full text, while a run of words is cut; read on hover, as the chip's width can change at any time. */
const cutTitle = shallowRef<string | undefined>();
function measure(event: PointerEvent): void {
  if (attrs.title !== undefined) return;
  const chip = event.currentTarget as HTMLElement;
  const cut = [...chip.querySelectorAll<HTMLElement>('[data-chip-words]')].some(
    (words) => words.scrollWidth > words.clientWidth,
  );
  cutTitle.value = cut ? (chip.textContent ?? '').trim() : undefined;
}
</script>

<template>
  <span
    data-slot="chip"
    class="bg-neutral-soft text-text-2 inline-flex h-[20px] max-w-full shrink-0 items-center gap-1 rounded-[6px] px-[7px] whitespace-nowrap [&>svg]:size-3 [&>svg]:shrink-0"
    :class="[TEXT_SMALL, mono && 'font-mono']"
    :title="cutTitle"
    @pointerenter="measure"
    ><Words :nodes="$slots.default?.() ?? []"
  /></span>
</template>
