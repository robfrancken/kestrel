import type { EngineId } from '@suite/contracts';
import type { EditorSettings } from '@suite/sql-editor';
import type { SqlDialect } from '@suite/sql-tools';
import { shallowRef, type ShallowRef } from 'vue';

import type { CoreClient } from '../../../../../shell/types';

// The SQL editors here are read-only previews; they still follow the user's editor font and size settings.

const DEFAULTS: EditorSettings = {
  fontFamily: '',
  fontSize: 13,
  tabSize: 2,
  lineNumbers: true,
  wordWrap: true,
  autocomplete: false,
};

export function useEditorSettings(core: CoreClient): ShallowRef<EditorSettings> {
  const settings = shallowRef<EditorSettings>(DEFAULTS);
  core.settings
    .get()
    .then((all) => {
      settings.value = {
        ...DEFAULTS,
        fontFamily: all['editor.fontFamily'],
        fontSize: all['editor.fontSize'],
        tabSize: all['editor.tabSize'],
        lineNumbers: all['editor.lineNumbers'],
      };
    })
    .catch(() => undefined);
  return settings;
}

export function dialectOf(engine: EngineId | null): SqlDialect {
  const known: readonly SqlDialect[] = ['postgres', 'mysql', 'mariadb', 'sqlite'];
  return known.find((dialect) => dialect === engine) ?? 'generic';
}
