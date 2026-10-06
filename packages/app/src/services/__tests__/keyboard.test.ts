import { describe, expect, it } from 'vitest';

import { createCommands } from '../commands';
import { createContextKeys } from '../context-keys';
import { installKeyboard } from '../keyboard';
import { buildKeymap } from '../keybindings';
import { buildRegistry } from '../../shell/registry';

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
