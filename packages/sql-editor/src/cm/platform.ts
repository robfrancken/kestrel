/** True on macOS (and iOS), where Mod is ⌘. Read once, when the editor loads, as CodeMirror does. */
export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform);
