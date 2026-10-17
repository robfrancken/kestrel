import type { Project, TimelineEvent } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import type { CoreClient } from '#app/shell/types';

// Home's Recent activity (home design §3 item 4): the newest timeline events across every Project, merged from each
// Project's own timeline, and when each Project last had one (its Home card says so). The projects session keeps it
// current while labs.projects is on.

export const HOME_ACTIVITY = 10;

const newestFirst = (a: TimelineEvent, b: TimelineEvent): number => b.at.localeCompare(a.at);

export const useActivityStore = defineStore('projects.activity', () => {
  /** The newest HOME_ACTIVITY events, newest first. */
  const events = shallowRef<TimelineEvent[]>([]);
  /** Each Project's newest event time (ISO), by Project id; a Project without events has none. */
  const latest = shallowRef<Record<string, string>>({});
  let generation = 0;

  /** Each Project's newest events, merged; a Project whose timeline can't be read is left out. */
  async function load(core: CoreClient, projects: readonly Project[]): Promise<void> {
    const mine = ++generation;
    const pages = await Promise.all(
      projects.map((project) =>
        core.timeline.list({ projectId: project.id, filter: {}, cursor: null, limit: HOME_ACTIVITY }).then(
          (page) => page.events,
          () => [],
        ),
      ),
    );
    // A newer load (the Projects changed meanwhile) owns the list now.
    if (mine !== generation) return;
    const all = pages.flat().sort(newestFirst);
    events.value = all.slice(0, HOME_ACTIVITY);
    const newest: Record<string, string> = {};
    for (const event of all) newest[event.projectId] ??= event.at;
    latest.value = newest;
  }

  /** An event the core appended (`timeline.appended`). */
  function add(event: TimelineEvent): void {
    if (events.value.some((e) => e.id === event.id)) return;
    events.value = [event, ...events.value].sort(newestFirst).slice(0, HOME_ACTIVITY);
    const known = latest.value[event.projectId];
    if (known === undefined || event.at > known)
      latest.value = { ...latest.value, [event.projectId]: event.at };
  }

  function clear(): void {
    generation++;
    events.value = [];
    latest.value = {};
  }

  return { events, latest, load, add, clear };
});
