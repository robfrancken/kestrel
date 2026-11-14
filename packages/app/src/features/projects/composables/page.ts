import type { TimelineFilter } from '@suite/contracts';

import type { PageService } from '#app/shell/types';
import { useProjectsUiStore } from '../stores/ui';

// The Projects page (UI design pass, UI-9): every Project as a list, or one Project with its environments, in the main
// area instead of a dialog. The page's params name the Project; the projects UI store holds how it shows it.

export const PROJECTS_PAGE = 'projects';

/** `pages.open`'s params for the Projects page: a Project's id, or none for the list of every Project. */
export interface ProjectsPageParams {
  projectId?: string;
}

/** The Project the page shows, from its params; null: the list. */
export function shownProjectId(params: unknown): string | null {
  const projectId = (params as ProjectsPageParams | null | undefined)?.projectId;
  return typeof projectId === 'string' ? projectId : null;
}

/** The list of every Project ("All projects"). */
export function showAllProjects(pages: PageService): void {
  pages.open(PROJECTS_PAGE, {} satisfies ProjectsPageParams);
}

/** One Project's page: its environments (on their editor with `environments`), or its timeline, filtered. */
export function showProject(
  pages: PageService,
  projectId: string,
  view: { environments?: boolean; timeline?: TimelineFilter } = {},
): void {
  const ui = useProjectsUiStore();
  ui.editingEnvironments = view.environments ?? false;
  ui.tab = view.timeline === undefined ? 'overview' : 'timeline';
  ui.timelineFilter = { ...view.timeline };
  pages.open(PROJECTS_PAGE, { projectId } satisfies ProjectsPageParams);
}

/** Leaves the Projects page, if it's on screen, for wherever the window was before it. */
export function leaveProjects(pages: PageService): void {
  if (pages.current()?.id === PROJECTS_PAGE) pages.back();
}
