import { readFileSync, renameSync, writeFileSync } from 'node:fs';

import { LOG_LEVELS, type LogLevel } from './logging';

// privacy.logLevel (UI clarity follow-ups from #535). The setting lives in the core's store, which main can't read
// before it forks the core, so main follows the setting (setting-follower.ts) and keeps the last value in
// <dataDir>/log-level. Each start reads it for main's own logger and forks the core with it (a core restart too): a
// change applies at the next start.

export interface LogLevelFile {
  /** The saved level; 'info', the setting's default, when there is none or it isn't one. */
  read(): LogLevel;
  /** Saves a level the setting changed to (temp file, then rename); the same level again writes nothing. */
  save(level: LogLevel): void;
}

export function createLogLevelFile(
  file: string,
  log: { warn(message: string, fields?: Record<string, unknown>): void },
): LogLevelFile {
  let saved: LogLevel | null = null;
  return {
    read() {
      let text = '';
      try {
        text = readFileSync(file, 'utf8').trim();
      } catch {
        // No file yet: the default.
      }
      saved = LOG_LEVELS.find((level) => level === text) ?? 'info';
      return saved;
    },
    save(level) {
      if (level === saved) return;
      try {
        const temp = `${file}.${process.pid}.tmp`;
        writeFileSync(temp, `${level}\n`);
        renameSync(temp, file);
        saved = level;
      } catch (error) {
        log.warn('Could not save the log level', { error: String(error) });
      }
    },
  };
}

/** The level this start logs at: SUITE_LOG_LEVEL=debug (development) wins over the saved one. */
export function startLogLevel(file: LogLevelFile, env: Record<string, string | undefined>): LogLevel {
  return env['SUITE_LOG_LEVEL'] === 'debug' ? 'debug' : file.read();
}
