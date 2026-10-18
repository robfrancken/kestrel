import path from 'node:path';

import {
  suiteError,
  TimelineEventSchema,
  type TimelineActor,
  type TimelineEvent,
  type TimelineFilter,
  type TimelinePage,
} from '@suite/contracts';
import { v7 as uuidv7 } from 'uuid';
import type { z } from 'zod';

import { writeAtomically } from '../util/atomic-write';
import type { EventBus, Logger } from '../services';
import type { AppStore } from '../store/types';
import { timelineJson, timelineMarkdown } from './export';

// The local Project timeline (suite principles §6): approvals, blocks and significant actions on protected
// environments, per Project, kept for `timeline.retention` and never transmitted. Applet core code appends through
// runtimeInternals(services).timeline.

export type TimelineInput = Omit<TimelineEvent, 'id' | 'at' | 'actor'> & {
  at?: string;
  actor?: TimelineActor;
};

export interface TimelineService {
  /**
   * Validates (TimelineEventSchema: size, secret-looking keys), stores, broadcasts timeline.appended; prunes that
   * Project every PRUNE_EVERY appends. Throws INVALID_INPUT for a bad event, NOT_FOUND for an unknown Project.
   */
  append(input: TimelineInput): TimelineEvent;
  /** Newest first; `cursor` is the previous page's nextCursor. INVALID_INPUT for a malformed cursor. */
  list(projectId: string, filter: TimelineFilter, cursor: string | null, limit: number): TimelinePage;
  /** Writes the matching events to `filePath` (absolute) as Markdown or JSON. */
  export(
    projectId: string,
    format: 'markdown' | 'json',
    filePath: string,
    filter: TimelineFilter,
  ): Promise<{ count: number }>;
  /** Applies timeline.retention to every Project; start-up maintenance. */
  pruneAll(): void;
}

export interface TimelineDeps {
  store: AppStore;
  events: EventBus;
  logger: Logger;
  now?: () => Date;
  newId?: () => string;
}

/** Appends to one Project between retention passes. */
const PRUNE_EVERY = 100;

/** INVALID_INPUT naming the first issue's path (or `what`), never its value. */
export function invalidInput(what: string, error: z.ZodError): Error {
  const issue = error.issues[0];
  const where = issue === undefined || issue.path.length === 0 ? what : issue.path.join('.');
  return suiteError('INVALID_INPUT', `${where}: ${issue?.message ?? 'invalid'}`);
}

const encodeCursor = (seq: number): string => Buffer.from(String(seq), 'utf8').toString('base64url');

function decodeCursor(cursor: string): number {
  const text = /^[A-Za-z0-9_-]+$/.test(cursor) ? Buffer.from(cursor, 'base64url').toString('utf8') : '';
  if (!/^[1-9]\d{0,15}$/.test(text)) throw suiteError('INVALID_INPUT', 'The timeline cursor is malformed');
  return Number(text);
}

export function createTimelineService(deps: TimelineDeps): TimelineService {
  const { store, events, logger } = deps;
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? (() => `tl_${uuidv7()}`);
  const appends = new Map<string, number>();

  const requireProject = (projectId: string): void => {
    if (!store.projects.get(projectId)) throw suiteError('NOT_FOUND', `Project ${projectId} not found`);
  };

  const prune = (projectId: string): void => {
    try {
      const removed = store.timeline.prune(projectId, store.settings.get()['timeline.retention'], now());
      if (removed > 0) logger.debug('Pruned the Project timeline', { projectId, removed });
    } catch (error) {
      // Maintenance: the next pass retries.
      logger.warn('Pruning the Project timeline failed', {
        projectId,
        error: error instanceof Error ? error.name : typeof error,
      });
    }
  };

  const time = (at: string | undefined): string => {
    if (at === undefined) return now().toISOString();
    const ms = Date.parse(at);
    if (Number.isNaN(ms)) throw suiteError('INVALID_INPUT', 'at: not a date and time');
    return new Date(ms).toISOString();
  };

  return {
    append(input) {
      const parsed = TimelineEventSchema.safeParse({
        ...input,
        id: newId(),
        at: time(input.at),
        actor: input.actor ?? { kind: 'user' },
      });
      if (!parsed.success) throw invalidInput('the timeline event', parsed.error);
      const event = parsed.data;
      requireProject(event.projectId);
      store.timeline.append(event);
      events.broadcast('timeline.appended', { event });
      const count = (appends.get(event.projectId) ?? 0) + 1;
      appends.set(event.projectId, count % PRUNE_EVERY);
      if (count >= PRUNE_EVERY) prune(event.projectId);
      return event;
    },

    list(projectId, filter, cursor, limit) {
      requireProject(projectId);
      const before = cursor === null ? null : decodeCursor(cursor);
      const page = store.timeline.page(projectId, filter, before, limit);
      return { events: page.events, nextCursor: page.lastSeq === null ? null : encodeCursor(page.lastSeq) };
    },

    async export(projectId, format, filePath, filter) {
      requireProject(projectId);
      if (!path.isAbsolute(filePath)) throw suiteError('INVALID_INPUT', 'Export to an absolute path');
      const found = store.timeline.all(projectId, filter);
      const text = format === 'json' ? timelineJson(found) : timelineMarkdown(found);
      await writeAtomically(filePath, text, { what: 'The timeline export' });
      return { count: found.length };
    },

    pruneAll() {
      for (const projectId of store.timeline.projectsWithEvents()) prune(projectId);
    },
  };
}
