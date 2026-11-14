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
    // The Meta key is labelled the way each system's keyboard is: Win on Windows, Super on Linux.
    expect(formatChord(parseChord('Meta+K', 'win32')!, 'win32')).toBe('Win+K');
    expect(formatChord(parseChord('Meta+K', 'linux')!, 'linux')).toBe('Super+K');
    expect(toAccelerator(chord, 'darwin')).toBe('CmdOrCtrl+Shift+P');
    expect(toAccelerator(parseChord('Ctrl+Tab', 'darwin')!, 'darwin')).toBe('Ctrl+Tab');
    expect(toAccelerator(parseChord('Mod+Enter', 'linux')!, 'linux')).toBe('CmdOrCtrl+Return');
  });

  it('gives no accelerator for a chord Electron cannot express, rather than a wrong one', () => {
    expect(toAccelerator(parseChord('Mod++', 'darwin')!, 'darwin')).toBe('CmdOrCtrl+Plus');
    expect(toAccelerator(parseChord('Mod+Shift+PageDown', 'linux')!, 'linux')).toBe(
      'CmdOrCtrl+Shift+PAGEDOWN',
    );
    expect(toAccelerator(parseChord('Mod+F24', 'win32')!, 'win32')).toBe('CmdOrCtrl+F24');
    expect(toAccelerator(parseChord('Mod+[', 'darwin')!, 'darwin')).toBe('CmdOrCtrl+[');
    for (const key of ['ß', 'é', 'F25', 'Dead', 'Unidentified', 'ContextMenu'])
      expect(toAccelerator(parseChord(`Mod+${key}`, 'darwin')!, 'darwin'), key).toBeNull();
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

  // UI clarity audit 2, item 3, and the review of #563: two commands clash when their applet scopes overlap, whatever
  // their `when` clauses, because the key runs only the first enabled one. The one exception is two default bindings:
  // they were curated to share a chord (split by tab type), so they are shared, not a conflict.
  it('reports a conflict wherever the scopes overlap, except between two default bindings', () => {
    const keymap = buildKeymap(
      [
        { commandId: 'code.run', spec: { key: 'Mod+Enter' }, scope: 'code' },
        { commandId: 'sites.toggle', spec: { key: 'Mod+Enter' }, scope: 'sites' },
        { commandId: 'db.run', spec: { key: 'Mod+R' }, scope: 'database' },
        { commandId: 'db.refresh', spec: { key: 'Mod+R' }, scope: 'database' },
        { commandId: 'db.cancel', spec: { key: 'Mod+.' }, scope: 'database' },
        { commandId: 'app.everywhere', spec: { key: 'Mod+J' }, scope: null },
        { commandId: 'sites.panel', spec: { key: 'Mod+J' }, scope: 'sites' },
        { commandId: 'app.close', spec: { key: 'Mod+W' }, scope: null },
        { commandId: 'deploy.cancel', spec: { key: 'Mod+.' }, scope: 'deploy' },
      ],
      // The user's own bindings: onto a database chord, a suite-wide one onto a chord of every applet, and one onto
      // another applet's chord. (The settings tests check real commands, each with its own `when`.)
      { 'db.cancel': { key: 'Mod+R' }, 'app.close': { key: 'Mod+J' }, 'deploy.cancel': { key: 'Mod+Enter' } },
      'linux',
    );
    // Defaults that share a chord never clash, in one applet or across them.
    expect(keymap.clashing('code.run')).toEqual([]);
    expect(keymap.clashing('sites.panel')).toEqual(['app.close']);
    // A binding the user made clashes with every overlapping scope.
    expect(keymap.clashing('db.cancel')).toEqual(['db.run', 'db.refresh']);
    expect(keymap.clashing('db.run')).toEqual(['db.cancel']);
    expect(keymap.clashing('app.close')).toEqual(['app.everywhere', 'sites.panel']);
    // Another applet's chord is still shared.
    expect(keymap.clashing('deploy.cancel')).toEqual([]);
    // A chord the command would get, as the keymap editor asks before it records one: a user binding.
    expect(keymap.clashing('code.run', parseChord('Mod+J', 'linux')!)).toEqual([
      'app.everywhere',
      'app.close',
    ]);
    // Recording the command's own default chord again is its default binding.
    expect(keymap.clashing('db.run', parseChord('Mod+R', 'linux')!)).toEqual(['db.cancel']);
    expect(keymap.conflicts()).toEqual([
      { chord: 'ctrl+r', commandIds: ['db.run', 'db.refresh', 'db.cancel'] },
      { chord: 'ctrl+j', commandIds: ['app.everywhere', 'sites.panel', 'app.close'] },
    ]);
  });
});
