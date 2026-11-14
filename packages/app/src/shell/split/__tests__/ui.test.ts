import { afterEach, describe, expect, it } from 'vitest';
import { nextTick } from 'vue';

import { createPaneUi } from '../ui';

// WP 5.14 (plan §2.5, §3): focusing a pane goes where its user left it, else to its front tab, else to its empty
// state's action; the live region repeats a message said twice.

afterEach(() => {
  document.body.innerHTML = '';
});

function panes(): { input: HTMLInputElement; tab: HTMLElement; action: HTMLElement } {
  document.body.innerHTML = `
    <div data-pane-id="p1"><div role="tab" aria-selected="false" tabindex="-1"></div>
      <div role="tab" aria-selected="true" tabindex="0" id="front"></div><input id="field" /></div>
    <div data-pane-id='p"2'><button data-testid="shared.emptyState.action" id="action"></button></div>`;
  return {
    input: document.getElementById('field') as HTMLInputElement,
    tab: document.getElementById('front') as HTMLElement,
    action: document.getElementById('action') as HTMLElement,
  };
}

describe('pane focus', () => {
  it('goes to the element last focused in the pane, while it is still there', async () => {
    const { input, tab } = panes();
    const ui = createPaneUi();
    ui.remember('p1', input);
    await ui.focus('p1');
    expect(document.activeElement).toBe(input);
    await ui.focus('p1', 'tab');
    expect(document.activeElement).toBe(tab);
    input.remove();
    (document.activeElement as HTMLElement | null)?.blur();
    await ui.focus('p1');
    expect(document.activeElement).toBe(tab);
  });

  it("goes to an empty pane's action, finding the pane by id without a selector", async () => {
    const { action } = panes();
    await createPaneUi().focus('p"2');
    expect(document.activeElement).toBe(action);
  });

  it('ignores a remembered element that has moved to another pane, and a pane that is gone', async () => {
    const { input, tab } = panes();
    const ui = createPaneUi();
    ui.remember('p"2', input);
    await ui.focus('p"2');
    expect(document.activeElement).not.toBe(input);
    await ui.focus('gone');
    ui.remember('p1', tab);
    await ui.focus('p1');
    expect(document.activeElement).toBe(tab);
  });
});

describe('pane announcements', () => {
  it('says each message, and the same one again', async () => {
    const ui = createPaneUi();
    ui.announce('Pane 2 of 2: orders');
    await nextTick();
    expect(ui.message.value).toBe('Pane 2 of 2: orders');
    ui.announce('Pane 2 of 2: orders');
    expect(ui.message.value).toBe('');
    await nextTick();
    expect(ui.message.value).toBe('Pane 2 of 2: orders');
  });
});
