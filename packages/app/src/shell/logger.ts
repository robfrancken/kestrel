// The app's logger (spec 04 §7): shipped code never writes to the console itself. It is silent in production builds
// and warns in DevTools in development. Fields hold names and codes, never what a tab, a query or a row holds.

export interface Logger {
  warn: (message: string, fields?: Readonly<Record<string, string>>) => void;
}

export function useLogger(): Logger {
  return {
    warn: (message, fields) => {
      // eslint-disable-next-line no-console -- the one place the app logs (spec 04 §7)
      if (import.meta.env.DEV) console.warn(message, fields ?? {});
    },
  };
}
