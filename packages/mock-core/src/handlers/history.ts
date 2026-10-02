import { defineMockHandlers } from '../runtime/define';

export default defineMockHandlers({
  'history.search': (query, { mock }) => {
    const text = query.text?.toLowerCase();
    return mock.history
      .filter(
        (e) =>
          (query.connectionId === undefined || e.connectionId === query.connectionId) &&
          (query.status === undefined || e.status === query.status) &&
          (query.before === undefined || e.executedAt < query.before) &&
          (text === undefined || e.sql.toLowerCase().includes(text)),
      )
      .sort((a, b) => b.executedAt.localeCompare(a.executedAt) || b.id.localeCompare(a.id))
      .slice(0, query.limit)
      .map((e) => structuredClone(e));
  },
  'history.delete': ({ ids }, { mock }) => {
    const doomed = new Set(ids);
    mock.history = mock.history.filter((e) => !doomed.has(e.id));
    mock.persist('history');
  },
  'history.clear': ({ connectionId }, { mock }) => {
    mock.history =
      connectionId === undefined ? [] : mock.history.filter((e) => e.connectionId !== connectionId);
    mock.persist('history');
  },
});
