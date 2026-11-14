// Durations as the spec writes them (03 §8): "120 ms", "3.4 s", then minutes, hours and days for long ones. The units
// come from the locale file (WP 5.22).

export function formatDuration(
  ms: number,
  t: (key: string, params: Record<string, unknown>) => string,
): string {
  if (ms < 1000) return t('serverActivity.duration.ms', { value: Math.round(ms) });
  if (ms < 60_000) return t('serverActivity.duration.seconds', { value: (ms / 1000).toFixed(1) });
  const seconds = Math.floor(ms / 1000);
  if (seconds < 3600)
    return t('serverActivity.duration.minutes', { minutes: Math.floor(seconds / 60), seconds: seconds % 60 });
  if (seconds < 86_400)
    return t('serverActivity.duration.hours', {
      hours: Math.floor(seconds / 3600),
      minutes: Math.floor((seconds % 3600) / 60),
    });
  return t('serverActivity.duration.days', {
    days: Math.floor(seconds / 86_400),
    hours: Math.floor((seconds % 86_400) / 3600),
  });
}
