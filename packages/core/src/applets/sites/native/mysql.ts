import { runtimeRoot, type NativeKind } from './config';
import { adminShutdown, filesFolder, mysqlFamilyEnv, optionFile, optionFileOf } from './mysql-family';

// A native MySQL (local sites Phase 3 plan §3.3): --initialize-insecure, so root has no password (Q10), from no option
// file; then the server from {brand}'s my.cnf alone (mysql-family.ts), and mysqladmin's shutdown to stop it.

export const mysql: NativeKind = {
  kind: 'mysql',
  standard: { port: 3306, uiPort: null },
  init: (ctx) => [
    [
      ctx.bin,
      '--no-defaults',
      '--initialize-insecure',
      `--datadir=${ctx.data}`,
      `--basedir=${runtimeRoot(ctx)}`,
    ],
  ],
  config: (ctx) => [optionFileOf(ctx, 'mysqld')],
  folders: (ctx) => [filesFolder(ctx)],
  run: (ctx) => [ctx.bin, `--defaults-file=${optionFile(ctx)}`],
  stop: (ctx) => adminShutdown(ctx, 'mysqladmin'),
  env: mysqlFamilyEnv,
};
