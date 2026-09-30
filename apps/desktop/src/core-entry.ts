import { packageName } from '@freetable/core';
import Database from 'better-sqlite3';
import type { MessagePortMain } from 'electron';

import { isPing, isWindowPortMessage, type Pong } from './shared/handshake';

/** Proves the native module loads in the utility process (WP 0.1 acceptance criterion 2). */
function probeSqlite(): string {
  try {
    const db = new Database(':memory:');
    const row = db.prepare('select sqlite_version() as version').get() as { version: string };
    db.close();
    return `ok ${row.version}`;
  } catch (error) {
    return `error ${error instanceof Error ? error.message : String(error)}`;
  }
}

const sqliteStatus = probeSqlite();

function serveWindow(port: MessagePortMain): void {
  port.on('message', (event) => {
    if (isPing(event.data)) {
      const reply: Pong = { type: 'pong', core: packageName, sqlite: sqliteStatus };
      port.postMessage(reply);
    }
  });
  port.start();
}

process.parentPort.on('message', (event) => {
  const [port] = event.ports;
  if (isWindowPortMessage(event.data) && port) serveWindow(port);
});
