import type { DeepLink, HandoffEnvelope, Project, ProjectEnvironment, ResolvedLink } from '@suite/contracts';

import type { CoreClient } from '#app/shell/types';

// Link resolution (suite principles §5.2): a link names a Project and an environment, and the recipient resolves them
// through its own configuration, from core data only. `project` matches Projects whose file name equals it, else those
// whose local name does; several → the user picks; none → explained. A command with a link target (a database
// connection) takes the environment's own link; several → the user picks; none → "Link one…". Nothing is guessed. A
// payload that names its own target (a branch site, 02 §5.bb) skips that step, and its receiver checks the environment.

export type Resolution =
  | {
      kind: 'ready';
      envelope: HandoffEnvelope;
      project: Project | null;
      environment: ProjectEnvironment | null;
    }
  | { kind: 'pickProject'; name: string; candidates: Project[] }
  | {
      kind: 'pickTarget';
      project: Project;
      environment: ProjectEnvironment;
      target: { applet: string; kind: string };
      candidates: ResolvedLink[];
    }
  | { kind: 'noProject'; name: string }
  | { kind: 'noEnvironment'; project: Project; env: string }
  | {
      kind: 'noTarget';
      project: Project;
      environment: ProjectEnvironment;
      target: { applet: string; kind: string };
    };

/** What the user chose on the sheet so far. */
export interface Choices {
  projectId?: string;
  targetId?: string;
}

/** The Projects a link's `project` names: by file name first, else by local name. */
function matching(projects: Project[], name: string): Project[] {
  const byFile = projects.filter((p) => p.fileName === name);
  return byFile.length > 0 ? byFile : projects.filter((p) => p.name === name);
}

/** The payload names the target itself (the spec's payloadTarget, 02 §5.bb): the receiver checks it, so no step. */
function namesTarget({ spec, payload }: DeepLink): boolean {
  const key = spec.payloadTarget;
  return key !== null && typeof payload === 'object' && payload !== null && Object.hasOwn(payload, key);
}

export async function resolveLink(
  core: CoreClient,
  link: DeepLink,
  choices: Choices = {},
): Promise<Resolution> {
  const { payload } = link;
  if (link.project === null)
    return { kind: 'ready', envelope: { payload }, project: null, environment: null };

  const candidates = matching(await core.projects.list(), link.project);
  const chosen = candidates.filter((p) => choices.projectId === undefined || p.id === choices.projectId);
  if (chosen.length === 0) return { kind: 'noProject', name: link.project };
  const [project] = chosen;
  if (chosen.length > 1 || project === undefined)
    return { kind: 'pickProject', name: link.project, candidates: chosen };

  if (link.env === null)
    return { kind: 'ready', envelope: { projectId: project.id, payload }, project, environment: null };
  const environment = project.environments.find((e) => e.key === link.env);
  if (!environment) return { kind: 'noEnvironment', project, env: link.env };

  const envelope: HandoffEnvelope = { projectId: project.id, environmentKey: environment.key, payload };
  const target = link.spec.target;
  if (target === null || namesTarget(link)) return { kind: 'ready', envelope, project, environment };
  const { links } = await core.projects.resolve({ projectId: project.id, environmentKey: environment.key });
  const linked = links.filter(
    (l) =>
      l.applet === target.applet &&
      l.kind === target.kind &&
      (choices.targetId === undefined || l.targetId === choices.targetId),
  );
  const [only] = linked;
  if (only === undefined) return { kind: 'noTarget', project, environment, target };
  if (linked.length > 1) return { kind: 'pickTarget', project, environment, target, candidates: linked };
  return { kind: 'ready', envelope: { ...envelope, targetId: only.targetId }, project, environment };
}
