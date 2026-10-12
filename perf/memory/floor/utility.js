/* eslint-disable @typescript-eslint/no-require-imports -- a CommonJS Electron entry, run as is */
// The floor's utility process (see main.js): loads nothing, or the modules the core loads at start.
const path = require('node:path');
const { createRequire } = require('node:module');

const kind = process.argv.at(-1);
const desktopRequire = createRequire(path.resolve(__dirname, '../../../apps/desktop/package.json'));

if (kind === 'modules' || kind === 'modules-worker') {
  const Database = desktopRequire('better-sqlite3');
  const db = new Database(':memory:');
  db.prepare('select sqlite_version()').get();
  db.close();
  for (const name of ['pg', 'pg-cursor', 'mysql2', 'ssh2']) desktopRequire(name);
}
// only-<module>: one of them alone (only-sqlite opens an in-memory database like the core's start-up check).
if (kind.startsWith('only-')) {
  const name = kind.slice('only-'.length);
  if (name === 'sqlite') new (desktopRequire('better-sqlite3'))(':memory:').prepare('select 1').get();
  else desktopRequire(name);
}
if (kind === 'modules-worker') {
  const { Worker } = require('node:worker_threads');
  new Worker('setInterval(() => {}, 1 << 30)', { eval: true });
}
// Stay alive, as the core does.
process.parentPort.on('message', () => {});
setInterval(() => {}, 1 << 30);
