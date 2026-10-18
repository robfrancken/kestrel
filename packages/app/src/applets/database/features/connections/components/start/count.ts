import { useI18n } from 'vue-i18n';

/** "No connections", "1 connection", "1,204 connections" (spec 03 §8: numbers use locale grouping). */
export function useCount(): (count: number) => string {
  const { t } = useI18n();
  return (count) =>
    count === 0
      ? t('connections.count.none')
      : count === 1
        ? t('connections.count.one')
        : t('connections.count.many', { count: count.toLocaleString() });
}
