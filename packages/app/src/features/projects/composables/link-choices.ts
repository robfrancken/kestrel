import type { Project, ProjectEnvironment, ResolvedLink } from '@suite/contracts';
import { computed } from 'vue';

import { useShell } from '#app/shell/use-shell';
import { attempt } from './actions';
import { linkKinds, type LinkKind } from './link-kinds';
import { leaveProjects } from './page';
import { useProjectsUiStore } from '../stores/ui';

// What an environment can still link, per kind, and linking or creating one (suite integration §5.3): for its ···
// menu's Link existing… and Create new…, and its empty rows' Link one.

export function useLinkChoices(
  project: () => Project,
  environment: () => ProjectEnvironment,
  linked: () => ResolvedLink[],
) {
  const ctx = useShell();
  const ui = useProjectsUiStore();
  const target = computed(() => ({ projectId: project().id, environmentKey: environment().key }));
  const kinds = linkKinds(
    ctx,
    (linkTo) => (ui.serverForm = { serverId: null, linkTo }),
    () => leaveProjects(ctx.pages),
  );

  const choices = computed(() =>
    kinds.map((kind) => ({
      kind,
      candidates: kind
        .candidates()
        .filter(
          (c) =>
            !linked().some((l) => l.applet === kind.applet && l.kind === kind.kind && l.targetId === c.id),
        ),
    })),
  );

  const link = (kind: LinkKind, targetId: string): Promise<unknown> =>
    attempt(ctx, 'projects.error.link', () =>
      ctx.core.projects.link({ ...target.value, applet: kind.applet, kind: kind.kind, targetId }),
    );
  const create = (kind: LinkKind): void => kind.create(target.value);

  return { kinds, choices, link, create };
}
