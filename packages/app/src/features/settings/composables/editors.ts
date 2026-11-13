// The code editors "Your code editor" offers as cards (board SetGeneral v2), with the command shell.editorCommand
// runs for each: the ones the setting's details list. Names are products: never translated.
export const EDITOR_PRESETS = [
  { id: 'vscode', name: 'VS Code', command: 'code -g {path}:{line}:{column}' },
  { id: 'phpstorm', name: 'PhpStorm', command: 'phpstorm --line {line} {path}' },
  { id: 'sublime', name: 'Sublime Text', command: 'subl {path}:{line}' },
] as const;

/** The preset a command is, "other" for any other command, '' for none. */
export function editorChoice(command: string): string {
  if (command.trim() === '') return '';
  return EDITOR_PRESETS.find((preset) => preset.command === command.trim())?.id ?? 'other';
}
