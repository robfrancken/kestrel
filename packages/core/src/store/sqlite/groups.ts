import type { ConnectionGroup } from '@suite/contracts';

import type { AppStore } from '../types';
import { byOrder, fromJson, toJson, type RepoContext } from './context';

export function createGroupsRepo({ db, open }: RepoContext): AppStore['groups'] {
  const all = db.prepare<[], { data: string }>('SELECT data FROM connection_groups');
  const get = db.prepare<[string], { data: string }>('SELECT data FROM connection_groups WHERE id = ?');
  const upsert = db.prepare<[string, string]>(
    'INSERT INTO connection_groups (id, data) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data',
  );
  const remove = db.prepare<[string]>('DELETE FROM connection_groups WHERE id = ?');
  const reparentGroups = db.prepare<[string | null, string]>(
    `UPDATE connection_groups SET data = json_set(data, '$.parentId', ?) WHERE data ->> '$.parentId' = ?`,
  );
  const regroupConnections = db.prepare<[string | null, string | null, string]>(
    `UPDATE connections SET group_id = ?, data = json_set(data, '$.groupId', ?) WHERE group_id = ?`,
  );

  const save = (group: ConnectionGroup): void => {
    upsert.run(group.id, toJson(group));
  };
  const deleteGroup = db.transaction((id: string, moveChildrenTo: string | null) => {
    remove.run(id);
    reparentGroups.run(moveChildrenTo, id);
    regroupConnections.run(moveChildrenTo, moveChildrenTo, id);
  });
  const reorder = db.transaction((items: { id: string; parentId: string | null; order: number }[]) => {
    for (const { id, parentId, order } of items) {
      const row = get.get(id);
      if (row) save({ ...fromJson<ConnectionGroup>(row.data), parentId, order });
    }
  });

  return {
    list() {
      open();
      return all
        .all()
        .map((row) => fromJson<ConnectionGroup>(row.data))
        .sort(byOrder);
    },
    save(group) {
      open();
      save(group);
      return fromJson<ConnectionGroup>(toJson(group));
    },
    delete(id, moveChildrenTo) {
      open();
      deleteGroup(id, moveChildrenTo);
    },
    reorder(items) {
      open();
      reorder(items);
    },
  };
}
