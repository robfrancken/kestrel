import type { KeybindingSpec } from '@suite/contracts';

// The keys the SQL editor handles itself (spec 03 §7.2 "Editor-internal keys", plus run, run all and format), as this
// feature's commands (SQL-10, APP-4). Each maps a command id to the id the editor's `keymap` prop uses.

export const EDITOR_KEY_COMMANDS: Readonly<Record<string, string>> = {
  'query.run': 'query.run',
  'query.runAll': 'query.runAll',
  'query.format': 'query.format',
  'query.toggleComment': 'editor.toggleComment',
  'query.find': 'editor.find',
  'query.replace': 'editor.replace',
  'query.addNextOccurrence': 'editor.addNextOccurrence',
  'query.undo': 'editor.undo',
  'query.redo': 'editor.redo',
};

const PLATFORM_KEY = { darwin: 'mac', win32: 'win', linux: 'linux' } as const;

/** The user's overrides of the editor's keys (spec 02 §9.5: editor id → key, '' unbinds); undefined without any. */
export function editorKeymapFor(
  overrides: Record<string, KeybindingSpec | null>,
  platform: 'darwin' | 'win32' | 'linux',
): Record<string, string> | undefined {
  const keymap: Record<string, string> = {};
  for (const [commandId, editorId] of Object.entries(EDITOR_KEY_COMMANDS)) {
    if (!Object.hasOwn(overrides, commandId)) continue;
    const spec = overrides[commandId];
    keymap[editorId] = spec ? (spec[PLATFORM_KEY[platform]] ?? spec.key ?? '') : '';
  }
  return Object.keys(keymap).length > 0 ? keymap : undefined;
}
