import type { ConnectionConfig, EnvironmentTag } from '@suite/contracts';
import { computed, type ComputedRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useConnectionsStore } from './stores/connections';
import { useSettingsStore } from './stores/settings';
import { useWorkspaceStore } from './stores/workspace';

// The window's environment cue (design-language design §3 item 5, §7 item 7): the effective environment is the active
// connection's, else (labs.projects on) the active Project environment's. Production and staging are loud (a top
// hairline and a wash behind the title bar); the others get the neutral pill only. Production is always red; otherwise
// the connection's own colour draws the hairline and the wash, and the pill always uses the tag's tokens (SAFE-4).

export interface EnvironmentCue {
  tag: EnvironmentTag;
  /** "shop-prod · Production", "shop · Staging"; the pill's text. */
  label: string;
  /** production and staging: hairline and wash; the others: the neutral pill only. */
  loud: boolean;
  /** Hairline colour (CSS): production → var(--env-production); else the connection colour, else var(--env-<tag>). */
  color: string;
  /** Wash (CSS): var(--env-<tag>-soft), or color-mix(in oklab, <connection colour> 12%, transparent). */
  wash: string;
}

const LOUD: ReadonlySet<EnvironmentTag> = new Set(['production', 'staging']);

/** Whether a tag gets the hairline and the wash. */
export const isLoud = (tag: EnvironmentTag): boolean => LOUD.has(tag);

export interface CueSource {
  connection: Pick<ConnectionConfig, 'name' | 'environment' | 'color'> | null;
  /** The active Project environment's tag; null without one, or with labs.projects off. */
  environmentTag: EnvironmentTag | null;
  /** "<Project> · <environment>", once the projects feature has resolved it. */
  scopeLabel: string | null;
}

/** The cue for a window's connection and Project environment; null when neither is there. */
export function environmentCue(source: CueSource, t: (key: string) => string): EnvironmentCue | null {
  const { connection } = source;
  const tag = connection?.environment ?? source.environmentTag;
  if (tag === null) return null;
  const name = t(`shell.environment.${tag}`);
  // A connection's own colour, never on production: production stays red (SAFE-4).
  const own = tag === 'production' ? null : (connection?.color ?? null);
  return {
    tag,
    label: connection ? `${connection.name} · ${name}` : (source.scopeLabel ?? name),
    loud: isLoud(tag),
    color: own ?? `var(--env-${tag})`,
    wash: own === null ? `var(--env-${tag}-soft)` : `color-mix(in oklab, ${own} 12%, transparent)`,
  };
}

/** The cue for this window, kept current with its connection, its Project environment and labs.projects. */
export function useEnvironmentCue(): ComputedRef<EnvironmentCue | null> {
  const connections = useConnectionsStore();
  const workspace = useWorkspaceStore();
  const settings = useSettingsStore();
  const { t } = useI18n();
  return computed(() => {
    const projects = settings.settings['labs.projects'];
    return environmentCue(
      {
        connection: connections.active,
        environmentTag: projects ? workspace.environmentTag : null,
        scopeLabel: projects ? workspace.scopeLabel : null,
      },
      t,
    );
  });
}
