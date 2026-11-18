import { ConnectionGroupSchema, suiteError } from '@suite/contracts';
import type { z } from 'zod';

import type { EntityAdapter } from './types';

// Connection groups (WP 5.20 plan §3.1): all but `collapsed`, which is this computer's view. A parent that would make
// a cycle is refused, as groups.save refuses it (handlers/groups.ts); a parent this computer doesn't have yet is kept.

const PortableGroupSchema = ConnectionGroupSchema.omit({ id: true, collapsed: true });
export type PortableGroup = z.output<typeof PortableGroupSchema>;

export const groupsAdapter: EntityAdapter<PortableGroup> = {
  kind: 'group',
  list: (ctx) =>
    new Map(ctx.store.groups.list().map((group) => [group.id, PortableGroupSchema.parse(group)])),
  parse: (_id, data) => PortableGroupSchema.parse(data),
  apply(ctx, id, incoming) {
    const groups = ctx.store.groups.list();
    const parents = new Map(groups.map((group) => [group.id, group.parentId]));
    parents.set(id, incoming.parentId);
    const seen = new Set<string>();
    for (let at: string | null | undefined = id; at != null; at = parents.get(at)) {
      if (seen.has(at)) throw suiteError('INVALID_INPUT', 'A group would contain itself');
      seen.add(at);
    }
    const local = groups.find((group) => group.id === id);
    ctx.store.groups.save({ ...incoming, id, collapsed: local?.collapsed ?? false });
  },
  // Its connections and subgroups move to the top, as a deletion here would leave them.
  remove: (ctx, id) => ctx.store.groups.delete(id, null),
  name: (_id, data) => data.name,
};
