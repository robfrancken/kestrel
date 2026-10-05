import { describe, expect, it } from 'vitest';

import {
  buildKeymap,
  chordFromEvent,
  formatChord,
  isGlobalChord,
  parseChord,
  specFor,
  toAccelerator,
} from '../keybindings';

describe('keybindings', () => {
  it('reads Mod as Cmd on macOS and Ctrl elsewhere', () => {
    expect(parseChord('Mod+Shift+P', 'darwin')).toEqual({
      ctrl: false,
      meta: true,
      alt: false,
      shift: true,
      key: 'p',
    });
    expect(parseChord('Mod+Shift+P', 'linux')).toEqual({
      ctrl: true,
      meta: false,
      alt: false,
      shift: true,
      key: 'p',
    });
    expect(parseChord('Ctrl+Tab', 'darwin')).toMatchObject({ ctrl: true, key: 'tab' });
    expect(parseChord('Mod+Return', 'win32')?.key).toBe('enter');
    expect(parseChord('Mod++', 'linux')?.key).toBe('+');
    expect(parseChord('Mod+A+B', 'linux')).toBeNull();
    expect(parseChord('', 'linux')).toBeNull();
  });

  it('picks the platform variant, else the default key', () => {
    const spec = { key: 'Ctrl+Alt+B', mac: 'Mod+Alt+B' };
    expect(specFor(spec, 'darwin')).toBe('Mod+Alt+B');
    expect(specFor(spec, 'win32')).toBe('Ctrl+Alt+B');
    expect(specFor({ win: 'F5' }, 'linux')).toBeNull();
  });

  it('matches events by physical letter, so Option-letter still matches on macOS', () => {
    const chord = chordFromEvent({
      key: 'π',
      code: 'KeyP',
      metaKey: true,
      altKey: true,
      ctrlKey: false,
      shiftKey: false,
    });
    expect(chord).toEqual({ ctrl: false, meta: true, alt: true, shift: false, key: 'p' });
    expect(
      chordFromEvent({
        key: 'Enter',
        code: 'Enter',
        metaKey: false,
        altKey: false,
        ctrlKey: true,
        shiftKey: false,
      }).key,
    ).toBe('enter');
  });

  it('follows the keyboard layout for letters and digits it types, so AZERTY and Dvorak shortcuts land', () => {
    const mods = { metaKey: true, altKey: false, ctrlKey: false, shiftKey: false };
    // AZERTY: the key labelled Z sits where QWERTY has W.
    expect(chordFromEvent({ key: 'z', code: 'KeyW', ...mods }).key).toBe('z');
    // Dvorak: the key labelled K sits where QWERTY has V.
    expect(chordFromEvent({ key: 'k', code: 'KeyV', ...mods }).key).toBe('k');
    // AZERTY digits need Shift; unshifted they type symbols, so the physical digit still matches.
    expect(chordFromEvent({ key: '&', code: 'Digit1', ...mods }).key).toBe('1');
    expect(chordFromEvent({ key: 'P', code: 'KeyP', ...mods, shiftKey: true }).key).toBe('p');
  });

  it('treats modifier chords and function keys as global, and plain keys as typing', () => {
    expect(isGlobalChord(parseChord('Mod+S', 'linux')!)).toBe(true);
    expect(isGlobalChord(parseChord('F5', 'linux')!)).toBe(true);
    expect(isGlobalChord(parseChord('Shift+K', 'linux')!)).toBe(false);
  });

  it('formats shortcuts and accelerators per platform', () => {
    const chord = parseChord('Mod+Shift+P', 'darwin')!;
    expect(formatChord(chord, 'darwin')).toBe('⇧⌘P');
    expect(formatChord(parseChord('Mod+Shift+P', 'linux')!, 'linux')).toBe('Ctrl+Shift+P');
    expect(formatChord(parseChord('Mod+Enter', 'darwin')!, 'darwin')).toBe('⌘↩');
    expect(toAccelerator(chord, 'darwin')).toBe('CmdOrCtrl+Shift+P');
    expect(toAccelerator(parseChord('Ctrl+Tab', 'darwin')!, 'darwin')).toBe('Ctrl+Tab');
    expect(toAccelerator(parseChord('Mod+Enter', 'linux')!, 'linux')).toBe('CmdOrCtrl+Return');
  });

  it('applies overrides, unbinds with null, and reports conflicts', () => {
    const keymap = buildKeymap(
      [
        { commandId: 'a.one', spec: { key: 'Mod+K' } },
        { commandId: 'a.two', spec: { key: 'Mod+L' } },
        { commandId: 'a.three', spec: { key: 'Mod+M' } },
        { commandId: 'a.four', spec: undefined },
      ],
      { 'a.two': { key: 'Mod+K' }, 'a.three': null, 'a.four': { key: 'Mod+Q' } },
      'linux',
    );
    expect(keymap.commandsFor(parseChord('Mod+K', 'linux')!)).toEqual(['a.one', 'a.two']);
    expect(keymap.chordFor('a.three')).toBeNull();
    expect(keymap.chordFor('a.four')?.key).toBe('q');
    expect(keymap.conflicts()).toEqual([{ chord: 'ctrl+k', commandIds: ['a.one', 'a.two'] }]);
  });
});
