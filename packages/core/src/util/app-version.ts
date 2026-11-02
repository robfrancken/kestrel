// The app's version, which main passes the core in its environment (`app.info`, the driver registry's minAppVersion).
export const appVersion = (): string => process.env['SUITE_APP_VERSION'] ?? '0.0.0';
