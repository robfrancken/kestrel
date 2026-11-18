import { describe, expect, it } from 'vitest';

import { createCommands } from '../commands';
import { createContextKeys } from '../context-keys';
import { installKeyboard, modalOpen } from '../keyboard';
import { buildKeymap } from '../keybindings';
import { buildRegistry } from '#app/shell/registry';

// Keyboard dispatch while typing (WP 0.4 item 6): AltGr arrives as Ctrl+Alt on Windows and Linux, and must type its
// character instead of running a Ctrl+Alt binding.

function setup() {
  const runs: string[] = [];
  const registry = buildRegistry([
    {
      id: 'x',
      commands: [
        { id: 'x.two', title: 't', keybinding: { key: 'Ctrl+Alt+2' }, run: () => void runs.push('two') },
      ],
    },
  ]);
  const context = createContextKeys('win32', (id) => registry.commands.has(id));
  const commands = createCommands(registry, context.view);
  const keymap = buildKeymap([{ commandId: 'x.two', spec: { key: 'Ctrl+Alt+2' } }], {}, 'win32');
  let listener: ((event: KeyboardEvent) => void) | null = null;
  installKeyboard(
    {
      addEventListener: (_type: string, handler: unknown) => void (listener = handler as typeof listener),
      removeEventListener: () => undefined,
    } as never,
    { keymap: () => keymap, commands, context: context.view },
  );
  const press = (target: EventTarget | null, altGraph: boolean): boolean => {
    let prevented = false;
    listener?.({
      key: '2',
      code: 'Digit2',
      ctrlKey: true,
      altKey: true,
      shiftKey: false,
      metaKey: false,
      target,
      defaultPrevented: false,
      getModifierState: (key: string) => key === 'AltGraph' && altGraph,
      preventDefault: () => void (prevented = true),
    } as unknown as KeyboardEvent);
    return prevented;
  };
  return { runs, press };
}

describe('installKeyboard', () => {
  it('runs a Ctrl+Alt binding outside inputs, and inside them without AltGr', async () => {
    const { runs, press } = setup();
    expect(press(document.body, false)).toBe(true);
    expect(press(document.createElement('input'), false)).toBe(true);
    await Promise.resolve();
    expect(runs).toEqual(['two', 'two']);
  });

  it('lets AltGr type its character in an input', async () => {
    const { runs, press } = setup();
    expect(press(document.createElement('input'), true)).toBe(false);
    await Promise.resolve();
    expect(runs).toEqual([]);
  });
});

describe('editor-owned keys', () => {
  it('leaves a command whose key the editor handles to the editor, while keeping it in the keymap', async () => {
    const runs: string[] = [];
    const registry = buildRegistry([
      {
        id: 'x',
        commands: [
          {
            id: 'x.find',
            title: 't',
            keybinding: { key: 'Mod+F' },
            editorKey: true,
            run: () => void runs.push('find'),
          },
        ],
      },
    ]);
    const context = createContextKeys('win32', (id) => registry.commands.has(id));
    const commands = createCommands(registry, context.view);
    const keymap = buildKeymap([{ commandId: 'x.find', spec: { key: 'Mod+F' } }], {}, 'win32');
    const holder: { listener?: (event: KeyboardEvent) => void } = {};
    installKeyboard(
      {
        addEventListener: (_type: string, handler: unknown) =>
          void (holder.listener = handler as typeof holder.listener),
        removeEventListener: () => undefined,
      } as never,
      { keymap: () => keymap, commands, context: context.view },
    );
    let prevented = false;
    holder.listener?.({
      key: 'f',
      code: 'KeyF',
      ctrlKey: true,
      altKey: false,
      shiftKey: false,
      metaKey: false,
      target: document.body,
      defaultPrevented: false,
      getModifierState: () => false,
      preventDefault: () => void (prevented = true),
    } as unknown as KeyboardEvent);
    await Promise.resolve();
    expect(prevented).toBe(false);
    expect(runs).toEqual([]);
    expect(keymap.chordFor('x.find')).not.toBeNull();
  });
});

// UI hunt 3 (#5): app shortcuts wait while a modal is open; a popover or a menu isn't one.
describe('modalOpen', () => {
  const content = (slot: string, state: string): HTMLElement => {
    const element = document.createElement('div');
    element.setAttribute('data-slot', slot);
    element.setAttribute('data-state', state);
    document.body.append(element);
    return element;
  };

  it.each(['dialog-content', 'alert-dialog-content', 'sheet-content', 'drawer-content'])(
    'is true while a %s is open',
    (slot) => {
      const element = content(slot, 'open');
      expect(modalOpen(document)).toBe(true);
      element.setAttribute('data-state', 'closed');
      expect(modalOpen(document)).toBe(false);
      element.remove();
    },
  );

  it('is false for an open popover', () => {
    const element = content('popover-content', 'open');
    expect(modalOpen(document)).toBe(false);
    element.remove();
  });
});
