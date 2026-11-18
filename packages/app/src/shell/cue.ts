import type { ConnectionConfig, EnvironmentTag } from '@suite/contracts';
import { computed, type ComputedRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useConnectionsStore } from './stores/connections';
import { useSettingsStore } from './stores/settings';
import { DATABASE_APPLET, useWorkspaceStore } from './stores/workspace';

// The window's environment cue (design-language design §3 item 5, §7 item 7). It follows the applet on screen: in the
// database applet, its active connection's environment, else the Project environment's; in every other applet, and on
// Home and the pages that cover an applet, the active Project environment's alone (labs.projects on), so a connection
// open in the database applet never colours another screen (SAFE-4). Production and staging are loud (the whole title bar tinted in the cue colour); the others get the
// neutral pill only. Production is always red; otherwise the connection's own colour draws the tint, and the pill
// always uses the tag's tokens (SAFE-4).

export interface EnvironmentCue {
  tag: EnvironmentTag;
  /** "shop-prod · Production", "shop · Staging"; the pill's text. */
  label: string;
  /** The active connection's environment, rather than the Project environment's. */
  fromConnection: boolean;
  /** production and staging: the tint; the others: the neutral pill only. */
  loud: boolean;
  /**
   * The cue colour (CSS) the title bar is tinted with: production → var(--env-production); else the connection colour,
   * else var(--env-staging-tint) for staging. null for the quiet tags.
   */
  color: string | null;
}

const LOUD: ReadonlySet<EnvironmentTag> = new Set(['production', 'staging']);

/** Whether a tag tints the title bar. */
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
  const loud = isLoud(tag);
  return {
    tag,
    label: connection ? `${connection.name} · ${name}` : (source.scopeLabel ?? name),
    fromConnection: connection !== null,
    loud,
    // Staging's own tint token: amber in light themes, whose staging colour is a dark text shade (UI hunt 2026-11-15).
    color: loud ? (own ?? (tag === 'staging' ? 'var(--env-staging-tint)' : `var(--env-${tag})`)) : null,
  };
}

/** The cue for this window, kept current with the applet on screen, its connection, the Project environment and labs.projects. */
export function useEnvironmentCue(): ComputedRef<EnvironmentCue | null> {
  const connections = useConnectionsStore();
  const workspace = useWorkspaceStore();
  const settings = useSettingsStore();
  const { t } = useI18n();
  return computed(() => {
    const projects = settings.settings['labs.projects'];
    return environmentCue(
      {
        // Home and pages cover the applet, so the database applet isn't on screen behind them.
        connection:
          workspace.activeApplet === DATABASE_APPLET && !workspace.covered ? connections.active : null,
        environmentTag: projects ? workspace.environmentTag : null,
        scopeLabel: projects ? workspace.scopeLabel : null,
      },
      t,
    );
  });
}
