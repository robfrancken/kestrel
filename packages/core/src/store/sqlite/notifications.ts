import type { SuiteNotification } from '@suite/contracts';

import type { AppStore } from '../types';
import { fromJson, toJson, type RepoContext } from './context';

// Suite principles §7: the in-app notification list; seq orders it, and only the newest `keep` stay.

interface Row {
  id: string;
  data: string;
  read: number;
  at: string;
}

type Data = Omit<SuiteNotification, 'id' | 'at' | 'read'>;

const toNotification = (row: Row): SuiteNotification => ({
  id: row.id,
  ...fromJson<Data>(row.data),
  at: row.at,
  read: row.read === 1,
});

export function createNotificationsRepo({ db, open }: RepoContext): AppStore['notifications'] {
  const insert = db.prepare<[string, string, number, string]>(
    'INSERT INTO notifications (id, data, read, at) VALUES (?, ?, ?, ?)',
  );
  const trim = db.prepare<[number]>(
    'DELETE FROM notifications WHERE seq NOT IN (SELECT seq FROM notifications ORDER BY seq DESC LIMIT ?)',
  );
  const list = db.prepare<[], Row>('SELECT id, data, read, at FROM notifications ORDER BY seq DESC');
  const readAll = db.prepare('UPDATE notifications SET read = 1');
  const readSome = db.prepare<[string]>(
    'UPDATE notifications SET read = 1 WHERE id IN (SELECT value FROM json_each(?))',
  );

  const add = db.transaction((notification: SuiteNotification, keep: number) => {
    const { id, at, read, ...data } = notification;
    insert.run(id, toJson(data), read ? 1 : 0, at);
    trim.run(keep);
  });

  return {
    add(notification, keep) {
      open();
      add(notification, keep);
    },
    list() {
      open();
      return list.all().map(toNotification);
    },
    markRead(ids) {
      open();
      if (ids === undefined) readAll.run();
      else readSome.run(JSON.stringify(ids));
    },
  };
}
