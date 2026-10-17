import type { CodeEnvironmentInfo, Project } from '@suite/contracts';
import { computed, shallowRef, watch } from 'vue';

import type { WorkbenchTab } from '../stores/tabs';
import { useTargetsStore, type Detected } from '../stores/targets';
import { workbench } from './context';
import { chipProject, effectiveRollback, laravelAt, targetKey, targetOf } from './target';

// What a tab's toolbar shows about where it runs (run-code design §6): the Project and its environments, the target's
// settings and problems, what its folder holds, and the rollback toggle's state, all as Run will see them.

/** Until the safety policy answers, production and staging count as protected. */
const LOUD = new Set(['production', 'staging']);

export function useTargetFacts(tab: () => WorkbenchTab) {
  const targets = useTargetsStore();
  const target = computed(() => targetOf(tab()));
  const projectId = computed(() => chipProject(tab()));
  const project = shallowRef<Project | null>(null);
  const environments = shallowRef<CodeEnvironmentInfo[]>([]);
  const detected = shallowRef<Detected | null>(null);
  const policy = shallowRef<boolean | null>(null);
  let projectRequest = 0;
  let factsRequest = 0;

  watch(
    [projectId, () => targets.revision],
    async ([id]) => {
      const mine = ++projectRequest;
      if (id === null) {
        project.value = null;
        environments.value = [];
        return;
      }
      const [found, infos] = await Promise.all([
        workbench()
          .core.projects.get({ projectId: id })
          .catch(() => null),
        targets.environments(id).catch((): CodeEnvironmentInfo[] => []),
      ]);
      if (mine !== projectRequest) return;
      project.value = found;
      environments.value = infos;
    },
    { immediate: true },
  );

  watch(
    [() => targetKey(target.value), () => targets.revision],
    async () => {
      const mine = ++factsRequest;
      const current = target.value;
      detected.value = null;
      policy.value = null;
      const [found, isProtected] = await Promise.all([
        targets.detect(current).catch(() => null),
        current.kind === 'environment'
          ? targets.isProtected(current.projectId, current.environmentKey).catch(() => null)
          : Promise.resolve(false),
      ]);
      if (mine !== factsRequest) return;
      detected.value = found;
      policy.value = isProtected;
    },
    { immediate: true },
  );

  const environment = computed(() => {
    const current = target.value;
    return current.kind === 'environment' && project.value?.id === current.projectId
      ? (project.value.environments.find((e) => e.key === current.environmentKey) ?? null)
      : null;
  });
  const info = computed(() => {
    const current = target.value;
    return current.kind === 'environment'
      ? (environments.value.find((e) => e.environmentKey === current.environmentKey) ?? null)
      : null;
  });
  const laravel = computed(() => laravelAt(target.value, info.value, detected.value));
  const isProtected = computed(() => policy.value ?? LOUD.has(environment.value?.tag ?? ''));
  const rollback = computed(() =>
    effectiveRollback(tab(), target.value, { laravel: laravel.value, protected: isProtected.value }),
  );

  return { target, project, environments, environment, info, detected, laravel, rollback };
}
