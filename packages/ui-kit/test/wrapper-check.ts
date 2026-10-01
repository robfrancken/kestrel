import { config, shallowMount, type VueWrapper } from '@vue/test-utils';
import { expect, vi } from 'vitest';
import { h, toHandlerKey, type Component } from 'vue';

// Stubs render their default slot, so a slot passed to a wrapper can be seen through the stubbed inner part.
config.global.renderStubDefaultSlot = true;

/** Event names a component declares, from its runtime `emits` option. */
function declaredEvents(component: Component): string[] {
  const emits = (component as { emits?: unknown }).emits;
  if (Array.isArray(emits)) return emits.filter((event): event is string => typeof event === 'string');
  if (emits !== null && typeof emits === 'object') return Object.keys(emits);
  return [];
}

function innerOf<Mounted extends VueWrapper>(mounted: Mounted, inner: Component): VueWrapper {
  const found = mounted.findComponent(inner);
  expect(found.exists(), 'the wrapper renders its inner shadcn part').toBe(true);
  return found;
}

/** The props an inner part received (its stub keeps the part's prop definitions). */
function propsOf(found: VueWrapper): Record<string, unknown> {
  return found.props();
}

/**
 * The smoke test every generated family test runs for each wrapper (WP 0.3 item 8, spec 03 §2.3).
 * The inner part is stubbed, so parts that need a parent context (DialogContent…) mount on their own.
 * Checks: it renders; a prop (`class`) and an attr (`data-testid`) reach the inner part; an event the inner part
 * declares reaches the consumer; the default slot renders.
 */
export function expectWrapperForwards(wrapper: Component, inner: Component): void {
  const [event] = declaredEvents(inner);
  const listener = vi.fn();
  const mounted = shallowMount(wrapper, {
    attrs: {
      class: 'probe-class',
      'data-testid': 'probe',
      ...(event ? { [toHandlerKey(event)]: listener } : {}),
    },
    slots: { default: () => h('span', { 'data-testid': 'slot-probe' }, 'slot') },
  });
  const found = innerOf(mounted, inner);
  expect(found.attributes('data-testid')).toBe('probe');
  const received = propsOf(found)['class'] ?? found.attributes('class');
  expect(received).toEqual(expect.stringContaining('probe-class'));
  if (event) {
    found.vm.$emit(event, 'payload');
    expect(listener).toHaveBeenCalledWith('payload');
  }
  expect(mounted.find('[data-testid="slot-probe"]').exists()).toBe(true);
  mounted.unmount();
}

/**
 * A wrapper's app-wide defaults (src/common/DEFAULTS.md) reach the inner part, and the consumer can override them.
 */
export function expectWrapperDefaults(
  wrapper: Component,
  inner: Component,
  defaults: { props: Record<string, string>; class: string | null },
): void {
  const plain = shallowMount(wrapper, { attrs: { class: 'consumer' } });
  const found = innerOf(plain, inner);
  for (const [key, value] of Object.entries(defaults.props)) {
    expect(propsOf(found)[key], `default ${key}`).toBe(value);
  }
  if (defaults.class !== null) {
    // The default class comes first, so the consumer's classes win conflicts in cn().
    expect(propsOf(found)['class']).toBe(`${defaults.class} consumer`);
  }
  plain.unmount();

  const overridden = shallowMount(wrapper, {
    attrs: Object.fromEntries(Object.keys(defaults.props).map((k) => [k, 'x'])),
  });
  const overriddenInner = innerOf(overridden, inner);
  for (const key of Object.keys(defaults.props)) {
    expect(propsOf(overriddenInner)[key], `explicit ${key} overrides the default`).toBe('x');
  }
  overridden.unmount();
}
