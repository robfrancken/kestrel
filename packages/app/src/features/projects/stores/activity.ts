import type { TimelineEvent } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import type { CoreClient } from '#app/shell/types';

// Home's "Lately" (UI design pass §3): the window's Project's newest timeline events. The projects session keeps it
// current while labs.projects is on.

export const LATELY = 3;

const newestFirst = (a: TimelineEvent, b: TimelineEvent): number => b.at.localeCompare(a.at);

export const useActivityStore = defineStore('projects.activity', () => {
  /** The Project's newest LATELY events, newest first. */
  const events = shallowRef<TimelineEvent[]>([]);
  /** The Project they are about; null: none. */
  let projectId: string | null = null;
  let generation = 0;

  /** The Project's newest events; none when its timeline can't be read. */
  async function load(core: CoreClient, project: string | null): Promise<void> {
    const mine = ++generation;
    projectId = project;
    const page =
      project === null
        ? []
        : await core.timeline.list({ projectId: project, filter: {}, cursor: null, limit: LATELY }).then(
            (page) => page.events,
            () => [],
          );
    // A newer load (the Project changed meanwhile) owns the list now.
    if (mine === generation) events.value = [...page].sort(newestFirst).slice(0, LATELY);
  }

  /** An event the core appended (`timeline.appended`), when it is about the Project. */
  function add(event: TimelineEvent): void {
    if (event.projectId !== projectId || events.value.some((e) => e.id === event.id)) return;
    events.value = [event, ...events.value].sort(newestFirst).slice(0, LATELY);
  }

  function clear(): void {
    generation++;
    projectId = null;
    events.value = [];
  }

  return { events, load, add, clear };
});
