import { toSuiteError, type MenuId } from '@suite/contracts';
import { computed, type ComputedRef } from 'vue';
import { useI18n } from 'vue-i18n';

import type { Failure } from '../../../../../shared/failure';
import type { MenuContext } from '../../../../../shell/types';
import { useShellInternal } from '../../../../../shell/use-shell';

// Menu contributions the welcome view renders itself (welcomeActions, connectionContext). FeatureContext has no
// menu API, so this reads the shell's registry, like the native menu does (services/menu.ts).

export interface MenuEntry {
  key: string;
  command: string;
  label: string;
  group: string;
  run(): void;
}

/** A failed entry goes to `onError`, which shows it in an ErrorDialog (WP 3.6, CONS-16). */
export function useMenuEntries(
  menu: MenuId,
  onError: (failure: Failure) => void,
  target: () => MenuContext['target'] = () => undefined,
): ComputedRef<MenuEntry[]> {
  const shell = useShellInternal();
  const { t } = useI18n();
  return computed(() => {
    const ctx: MenuContext = Object.assign(Object.create(shell.context.view) as MenuContext, {
      target: target(),
    });
    return shell.registry.menus
      .filter(
        (m) =>
          m.menu === menu &&
          shell.commands.exists(m.command) &&
          shell.commands.inScope(m.command) &&
          (m.when?.(ctx) ?? true),
      )
      .sort((a, b) => (a.group ?? '').localeCompare(b.group ?? '') || (a.order ?? 0) - (b.order ?? 0))
      .map((m, index) => {
        const label = t(m.title ?? shell.commands.get(m.command)?.title ?? m.command);
        return {
          key: `${index}:${m.command}`,
          command: m.command,
          label,
          group: m.group ?? '',
          run: () => {
            const args = m.args?.(ctx);
            // A localized title above the error's own words (WP 3.6, CONS-3, CONS-16).
            void shell.commands
              .run(m.command, args, 'menu')
              .catch((error: unknown) =>
                onError({
                  title: t('connections.menuFailed', { action: label }),
                  error: toSuiteError(error),
                }),
              );
          },
        };
      });
  });
}
