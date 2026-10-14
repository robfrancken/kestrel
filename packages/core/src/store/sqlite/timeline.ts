import type { TimelineEvent, TimelineFilter } from '@suite/contracts';

import { TIMELINE_EXPORT_MAX, type AppStore } from '../types';
import { fromJson, toJson, type RepoContext } from './context';

// Suite principles §6: the Project timeline. seq orders it; rows go with their Project (ON DELETE CASCADE).

interface Row {
  seq: number;
  id: string;
  project_id: string;
  environment_key: string | null;
  applet: string;
  kind: string;
  outcome: string | null;
  summary: string;
  target_ref: string | null;
  actor: string;
  rung: string | null;
  rung_source: string | null;
  at: string;
  link: string | null;
  data: string;
}

const toEvent = (row: Row): TimelineEvent => ({
  id: row.id,
  projectId: row.project_id,
  environmentKey: row.environment_key,
  applet: row.applet,
  kind: row.kind as TimelineEvent['kind'],
  outcome: row.outcome as TimelineEvent['outcome'],
  summary: row.summary,
  targetRef: row.target_ref,
  actor: fromJson<TimelineEvent['actor']>(row.actor),
  rung: row.rung as TimelineEvent['rung'],
  rungSource: row.rung_source as TimelineEvent['rungSource'],
  at: row.at,
  link: row.link,
  data: fromJson<TimelineEvent['data']>(row.data),
});

/** The WHERE clause and its parameters for one Project and a filter. */
function where(projectId: string, filter: TimelineFilter): { sql: string; params: unknown[] } {
  const clauses = ['project_id = ?'];
  const params: unknown[] = [projectId];
  if (filter.environmentKey !== undefined) {
    clauses.push('environment_key = ?');
    params.push(filter.environmentKey);
  }
  if (filter.applet !== undefined) {
    clauses.push('applet = ?');
    params.push(filter.applet);
  }
  if (filter.actor !== undefined) {
    clauses.push("json_extract(actor, '$.kind') = ?");
    params.push(filter.actor);
  }
  if (filter.kind !== undefined) {
    clauses.push('kind = ?');
    params.push(filter.kind);
  }
  return { sql: clauses.join(' AND '), params };
}

export function createTimelineRepo({ db, open }: RepoContext): AppStore['timeline'] {
  const insert = db.prepare(
    `INSERT INTO timeline_events (id, project_id, environment_key, applet, kind, outcome, summary, target_ref, actor,
       rung, rung_source, at, link, data)
     VALUES (@id, @projectId, @environmentKey, @applet, @kind, @outcome, @summary, @targetRef, @actor, @rung,
       @rungSource, @at, @link, @data)`,
  );
  const pruneOld = db.prepare<[string, string]>(
    'DELETE FROM timeline_events WHERE project_id = ? AND at < ?',
  );
  const pruneBeyond = db.prepare<[string, string, number]>(
    `DELETE FROM timeline_events WHERE project_id = ? AND seq < (
       SELECT seq FROM timeline_events WHERE project_id = ? ORDER BY seq DESC LIMIT 1 OFFSET ?)`,
  );
  const projects = db.prepare<[], { project_id: string }>('SELECT DISTINCT project_id FROM timeline_events');

  const select = (projectId: string, filter: TimelineFilter, before: number | null, limit: number): Row[] => {
    const { sql, params } = where(projectId, filter);
    const older = before === null ? '' : ' AND seq < ?';
    return db
      .prepare<unknown[], Row>(`SELECT * FROM timeline_events WHERE ${sql}${older} ORDER BY seq DESC LIMIT ?`)
      .all(...params, ...(before === null ? [] : [before]), limit);
  };

  const prune = db.transaction((projectId: string, days: number, maxEntries: number, now: Date): number => {
    const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString();
    return (
      pruneOld.run(projectId, cutoff).changes + pruneBeyond.run(projectId, projectId, maxEntries - 1).changes
    );
  });

  return {
    append(event) {
      open();
      insert.run({ ...event, actor: toJson(event.actor), data: toJson(event.data) });
    },
    page(projectId, filter, before, limit) {
      open();
      const rows = select(projectId, filter, before, limit + 1);
      const kept = rows.slice(0, limit);
      return {
        events: kept.map(toEvent),
        lastSeq: rows.length > limit ? (kept.at(-1)?.seq ?? null) : null,
      };
    },
    all(projectId, filter) {
      open();
      return select(projectId, filter, null, TIMELINE_EXPORT_MAX).map(toEvent);
    },
    prune(projectId, { days, maxEntries }, now) {
      open();
      return prune(projectId, days, maxEntries, now);
    },
    projectsWithEvents() {
      open();
      return projects.all().map((row) => row.project_id);
    },
  };
}
