import { inside, runtimeRoot, sibling, type NativeKind } from './config';
import { adminShutdown, filesFolder, mysqlFamilyEnv, optionFile, optionFileOf } from './mysql-family';

// A native MariaDB (local sites Phase 3 plan §3.3), as MySQL without the X Protocol: mariadb-install-db sets up the
// data folder with root by its normal password, which is none (Q10), and looks up no host name (a computer whose own
// name doesn't resolve would fail it otherwise); on Windows its own mariadb-install-db.exe does. That one takes no
// --no-defaults (an unknown option to it) and reads no option file: it never calls load_defaults, and its bootstrap
// runs mysqld with --defaults-file=my.ini, the file it writes into the data folder (review of #355). Then the server from
// {brand}'s my.cnf alone, and mariadb-admin's shutdown to stop it.

export const mariadb: NativeKind = {
  kind: 'mariadb',
  standard: { port: 3306, uiPort: null },
  init: (ctx) =>
    ctx.platform === 'win32'
      ? [[sibling(ctx, 'mariadb-install-db'), `--datadir=${ctx.data}`]]
      : [
          [
            inside(ctx, inside(ctx, runtimeRoot(ctx), 'scripts'), 'mariadb-install-db'),
            '--no-defaults',
            `--datadir=${ctx.data}`,
            `--basedir=${runtimeRoot(ctx)}`,
            '--auth-root-authentication-method=normal',
            '--skip-name-resolve',
          ],
        ],
  config: (ctx) => [optionFileOf(ctx, 'mariadbd')],
  folders: (ctx) => [filesFolder(ctx)],
  run: (ctx) => [ctx.bin, `--defaults-file=${optionFile(ctx)}`],
  stop: (ctx) => adminShutdown(ctx, 'mariadb-admin'),
  env: mysqlFamilyEnv,
};
