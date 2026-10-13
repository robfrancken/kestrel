import { afterEach, describe, expect, it } from 'vitest';
import { shallowRef } from 'vue';

import { createTypeahead, type Typeahead, type TypeaheadTarget } from '../composables/typeahead';

// Keys typed between Mod+P and the palette's input taking focus.

let typeahead: Typeahead | null = null;
afterEach(() => typeahead?.stop());

function setup(): {
  target: TypeaheadTarget;
  key: (key: string, extra?: KeyboardEventInit) => KeyboardEvent;
} {
  const target: TypeaheadTarget = {
    open: shallowRef(true),
    query: shallowRef(''),
    focused: shallowRef(false),
    enter: shallowRef(null),
  };
  typeahead = createTypeahead(target);
  typeahead.start();
  const key = (k: string, extra: KeyboardEventInit = {}): KeyboardEvent => {
    const event = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra });
    document.body.dispatchEvent(event);
    return event;
  };
  return { target, key };
}

describe('typeahead', () => {
  it('types plain keys and Backspace into the text, holds Enter, and lets shortcuts through', () => {
    const { target, key } = setup();
    for (const k of 'ordx') key(k);
    expect(key('Backspace').defaultPrevented).toBe(true);
    expect(key('a', { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(key('ArrowDown').defaultPrevented).toBe(false);
    key('Enter');
    expect(target.query.value).toBe('ord');
    expect(target.enter.value).toEqual({ modified: false });
  });

  it('stops once the input has focus', () => {
    const { target, key } = setup();
    key('o');
    target.focused.value = true;
    expect(key('r').defaultPrevented).toBe(false);
    target.focused.value = false;
    key('d');
    expect(target.query.value).toBe('o');
  });

  it('closes the palette on Escape and stops', () => {
    const { target, key } = setup();
    key('Escape');
    expect(target.open.value).toBe(false);
    target.open.value = true;
    key('x');
    expect(target.query.value).toBe('');
  });
});
