import type { Project, TimelineEvent } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import type { CoreClient } from '#app/shell/types';

// Home's Recent activity (home design §3 item 4): the newest timeline events across every Project, merged from each
// Project's own timeline. The projects session keeps it current while labs.projects is on.

export const HOME_ACTIVITY = 10;

const newestFirst = (a: TimelineEvent, b: TimelineEvent): number => b.at.localeCompare(a.at);

export const useActivityStore = defineStore('projects.activity', () => {
  /** The newest HOME_ACTIVITY events, newest first. */
  const events = shallowRef<TimelineEvent[]>([]);
  let generation = 0;

  /** Each Project's newest events, merged; a Project whose timeline can't be read is left out. */
  async function load(core: CoreClient, projects: readonly Project[]): Promise<void> {
    const mine = ++generation;
    const pages = await Promise.all(
      projects.map((project) =>
        core.timeline
          .list({ projectId: project.id, filter: {}, cursor: null, limit: HOME_ACTIVITY })
          .then(
            (page) => page.events,
            () => [],
          ),
      ),
    );
    // A newer load (the Projects changed meanwhile) owns the list now.
    if (mine !== generation) return;
    events.value = pages.flat().sort(newestFirst).slice(0, HOME_ACTIVITY);
  }

  /** An event the core appended (`timeline.appended`). */
  function add(event: TimelineEvent): void {
    if (events.value.some((e) => e.id === event.id)) return;
    events.value = [event, ...events.value].sort(newestFirst).slice(0, HOME_ACTIVITY);
  }

  function clear(): void {
    generation++;
    events.value = [];
  }

  return { events, load, add, clear };
});
