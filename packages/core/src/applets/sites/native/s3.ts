import { withoutEnv, type NativeKind } from './config';

// S3-compatible storage (B8, 2.76.0; WP 13.25): the user's own RustFS, its S3 API and its console both on 127.0.0.1
// (RustFS listens on every interface unless told), its objects in the instance's data folder. It signs with the pair the
// core made for this computer (s3-keys.ts), which only its environment carries. It never sees a RUSTFS_ or MINIO_
// variable of the user's: those change its listeners, its credentials, its console's CORS and where it sends telemetry.
// It never checks for updates. Its console opens in the system browser, as Mailpit's UI does.

export const s3: NativeKind = {
  kind: 's3',
  standard: { port: 9000, uiPort: 9001 },
  init: () => null,
  config: () => [],
  run: (ctx) => [
    ctx.bin,
    'server',
    '--address',
    `127.0.0.1:${ctx.port}`,
    '--console-address',
    `127.0.0.1:${ctx.uiPort ?? s3.standard.uiPort}`,
    ctx.data,
  ],
  stop: () => null,
  env: (base, ctx) => ({
    ...withoutEnv(base, ['RUSTFS_', 'MINIO_']),
    RUSTFS_CHECK_UPDATE: 'false',
    ...(ctx?.keys
      ? { RUSTFS_ACCESS_KEY: ctx.keys.accessKeyId, RUSTFS_SECRET_KEY: ctx.keys.secretAccessKey }
      : {}),
  }),
};
