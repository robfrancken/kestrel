import { afterEach, describe, expect, it } from 'vitest';

import { focusLost, focusTestId, takeFocusIfLost, useMenuDialogFocus } from '../focus';

// Where focus goes when an action replaces the control it came from (the keyboard hunt of 2026-11-18): new content
// takes focus only when it was lost to the body, and a dialog a menu item opened returns focus to the menu's trigger.

afterEach(() => {
  document.body.innerHTML = '';
});

function button(testId: string): HTMLButtonElement {
  const element = document.createElement('button');
  element.dataset['testid'] = testId;
  document.body.append(element);
  return element;
}

describe('takeFocusIfLost', () => {
  it('focuses new content when the focused control has left the page', () => {
    const opener = button('opener');
    opener.focus();
    opener.remove();
    expect(focusLost()).toBe(true);
    const content = button('content');
    takeFocusIfLost(content);
    expect(document.activeElement).toBe(content);
  });

  it('leaves focus where it is when something holds it', () => {
    const field = button('field');
    field.focus();
    takeFocusIfLost(button('content'));
    expect(document.activeElement).toBe(field);
  });

  it('does nothing without an element', () => {
    expect(() => takeFocusIfLost(null)).not.toThrow();
  });
});

describe('focusTestId', () => {
  it('focuses the element with that test id, and ignores one that is not on the page', () => {
    const more = button('connections.welcome.header.more');
    focusTestId('connections.welcome.header.more');
    expect(document.activeElement).toBe(more);
    expect(() => focusTestId('nowhere')).not.toThrow();
  });
});

describe('useMenuDialogFocus', () => {
  /** A menu named by its trigger, as reka's dropdown menu is, with one focused item. */
  function menu(): { trigger: HTMLButtonElement; item: HTMLElement } {
    const trigger = button('sites.header.more');
    trigger.id = 'menu-trigger';
    const content = document.createElement('div');
    content.setAttribute('role', 'menu');
    content.setAttribute('aria-labelledby', 'menu-trigger');
    const item = document.createElement('div');
    item.setAttribute('role', 'menuitem');
    item.tabIndex = -1;
    content.append(item);
    document.body.append(content);
    item.focus();
    return { trigger, item };
  }

  it("returns focus to the menu's trigger once the item that opened the dialog is gone", () => {
    const { trigger, item } = menu();
    const focus = useMenuDialogFocus();
    focus.onOpen();
    item.closest('[role="menu"]')?.remove();
    const close = new Event('close', { cancelable: true });
    focus.onClose(close);
    expect(close.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(trigger);
  });

  it("leaves a dialog that didn't come from a menu to its own focus return", () => {
    button('opener').focus();
    const focus = useMenuDialogFocus();
    focus.onOpen();
    const close = new Event('close', { cancelable: true });
    focus.onClose(close);
    expect(close.defaultPrevented).toBe(false);
  });

  it('forgets the trigger after closing, so a later open from elsewhere returns normally', () => {
    const { item } = menu();
    const focus = useMenuDialogFocus();
    focus.onOpen();
    focus.onClose(new Event('close', { cancelable: true }));
    item.closest('[role="menu"]')?.remove();
    button('opener').focus();
    focus.onOpen();
    const close = new Event('close', { cancelable: true });
    focus.onClose(close);
    expect(close.defaultPrevented).toBe(false);
  });
});
