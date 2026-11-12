import type { EnvironmentTag, ResolvedEnvironment } from '@suite/contracts';
import { shallowRef } from 'vue';

import type { CoreClient } from '#app/shell/types';
import type { ConnectionChoice, ConnectionOption } from './choose';

// The connection picker's flow (query-lens design §4.2), shared by `code`'s Explain and `sites`' request inspector:
// the chooser's answer (choose.ts) becomes a connection id, asking the user through ConnectionPicker.vue when it
// takes a choice. Each caller keeps its own picker state and says how a failed link is reported.

/** What the connection picker asks: the several linked connections, or saved ones and why. */
export interface ConnectionPickerRequest {
  /** null for the menu of several linked connections. */
  reason: 'engineMismatch' | 'noLinks' | 'noProject' | null;
  options: ConnectionOption[];
  /** Laravel's driver name of the query, for the explanations. */
  driver: string;
  /** The query's environment by name; null outside a Project. */
  environment: string | null;
  /**
   * "Link to <Project> · <environment>", and the environment's tag: ticked by default only for a connection with the
   * same tag. Null when the picker can't link.
   */
  linkTo: { project: string; environment: string; tag: EnvironmentTag } | null;
}

/** The user's choice; `link` asks for the connection to be linked to the query's environment first. */
export type ConnectionPick = { connectionId: string; link: boolean } | null;

/** One picker's state: the request on screen and how to ask. A newer request dismisses an older one. */
export function connectionPickerState() {
  const current = shallowRef<{
    request: ConnectionPickerRequest;
    resolve(pick: ConnectionPick): void;
  } | null>(null);

  /** Shows the picker; resolves with the choice, or null when it's dismissed. */
  function pick(request: ConnectionPickerRequest): Promise<ConnectionPick> {
    current.value?.resolve(null);
    return new Promise((resolve) => {
      current.value = {
        request,
        resolve: (answer) => {
          current.value = null;
          resolve(answer);
        },
      };
    });
  }

  return { current, pick };
}

export interface SettleContext {
  /** Laravel's driver name of the query. */
  driver: string | undefined;
  /** The query's environment with its links; null outside a Project. */
  place: ResolvedEnvironment | null;
  ask(request: ConnectionPickerRequest): Promise<ConnectionPick>;
  /** Links the pick to `place`'s environment; false when that failed (the caller has said why). */
  link(connectionId: string, place: ResolvedEnvironment): Promise<boolean>;
}

/** The connection a choice comes to: the one link that fits, else the user's pick. Null when there's none. */
export async function settleChoice(choice: ConnectionChoice, context: SettleContext): Promise<string | null> {
  if (choice.kind === 'hidden') return null;
  if (choice.kind === 'use') return choice.connectionId;
  const { place } = context;
  const pick = await context.ask({
    reason: choice.kind === 'menu' ? null : choice.reason,
    options: choice.options,
    driver: context.driver ?? '',
    environment: place?.environment.name ?? null,
    linkTo:
      choice.kind === 'picker' && choice.canLink && place
        ? { project: place.project.name, environment: place.environment.name, tag: place.environment.tag }
        : null,
  });
  if (!pick) return null;
  if (pick.link && place && !(await context.link(pick.connectionId, place))) return null;
  return pick.connectionId;
}

/** Links a connection to the query's environment, as the picker's ticked "Link to" asks. */
export async function linkConnection(
  core: Pick<CoreClient, 'projects'>,
  place: ResolvedEnvironment,
  connectionId: string,
): Promise<void> {
  await core.projects.link({
    projectId: place.project.id,
    environmentKey: place.environment.key,
    applet: 'database',
    kind: 'connection',
    targetId: connectionId,
  });
}
