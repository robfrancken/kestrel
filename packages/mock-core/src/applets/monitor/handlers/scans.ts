import { MONITOR_INVENTORY_PAGE_MAX } from '@suite/contracts';

import { defineMockHandlers } from '#mock-core/runtime/define';
import { scansOf, startScan } from '../scanning';
import { inventoryOf } from '../security';
import { monitorStore } from '../store';
import { notFound, pageOf, targetOf } from '../views';

// monitor.scans.* and monitor.inventory.list in the mock (monitor applet design §4.6, MON-21 and MON-23; WP 16.9 for
// WP 16.15): a scan plays its steps as monitor.scan.changed; the inventory is what the last scan found installed.

export default defineMockHandlers({
  'monitor.scans.run': (target, { mock }) => ({ scanId: startScan(mock, targetOf(mock, target), 'manual') }),

  'monitor.scans.get': ({ scanId }, { mock }) =>
    structuredClone(
      monitorStore(mock).scans.find((scan) => scan.scanId === scanId) ?? notFound('scan', scanId),
    ),

  'monitor.scans.list': (target, { mock }) => {
    targetOf(mock, target);
    return { scans: structuredClone(scansOf(mock, target)) };
  },

  'monitor.inventory.list': ({ scope, query, check, cursor, ...target }, { mock }) => {
    const needle = query?.toLowerCase();
    const items = inventoryOf(mock, targetOf(mock, target)).filter(
      (item) =>
        (scope === undefined || item.scope === scope) &&
        (check === undefined || item.check === check) &&
        (needle === undefined || item.package.name.toLowerCase().includes(needle)),
    );
    const { page, nextCursor } = pageOf(items, cursor, MONITOR_INVENTORY_PAGE_MAX);
    return { items: page, nextCursor };
  },
});
