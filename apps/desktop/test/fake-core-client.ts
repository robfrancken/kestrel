import { defaultSettings, type Settings } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';

// A core client with just what the main process's setting followers use: events, settings.get and close.

type Handler = (payload: unknown) => void;

export function fakeSettingsClient(stored: Partial<Settings>) {
  const handlers = new Map<string, Handler[]>();
  let answer: (settings: Settings) => void = () => undefined;
  let closed = false;
  const answered = new Promise<Settings>((resolve) => (answer = resolve));
  const client = {
    on(event: string, handler: Handler) {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
      return () =>
        handlers.set(
          event,
          (handlers.get(event) ?? []).filter((h) => h !== handler),
        );
    },
    settings: { get: () => answered },
    close() {
      closed = true;
    },
  };
  return {
    client: client as unknown as CoreClient,
    /** settings.get answers with the stored settings. */
    answer: async () => {
      answer({ ...defaultSettings(), ...stored });
      await answered;
      await Promise.resolve();
    },
    /** settings.changed fires with these values. */
    change: (changed: Partial<Settings>) => {
      for (const handler of handlers.get('settings.changed') ?? [])
        handler({ settings: { ...defaultSettings(), ...changed } });
    },
    closed: () => closed,
  };
}
