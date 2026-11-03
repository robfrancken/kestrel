import { defaultSettings, isSuiteError, type SettingKey, type Settings } from '@suite/contracts';
import { computed, shallowRef, type ComputedRef, type ShallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShellInternal } from '#app/shell/use-shell';
import { describeSetting, type ControlDescriptor } from './schema';

// One setting's value, default and inline error (WP 2.7 item 2). Values go through `settings.set`, which the core
// validates against the schema; a rejected value leaves the setting as it was and shows why. A refusal with a reason the
// setting's own locale explains (`settings.setting.<key>.error.<reason>`) shows that text instead.

export interface SettingState {
  descriptor: ControlDescriptor;
  value: ComputedRef<unknown>;
  isDefault: ComputedRef<boolean>;
  error: ShallowRef<string | null>;
  /** Applies a value (a number control passes its text); resolves false when it was rejected. */
  apply(value: unknown): Promise<boolean>;
  reset(): Promise<void>;
}

export function useSetting(key: SettingKey): SettingState {
  const shell = useShellInternal();
  const i18n = useI18n();
  const descriptor = describeSetting(key);
  const fallback = JSON.stringify(defaultSettings()[key]);
  const value = computed<unknown>(() => shell.settings.settings[key]);
  const error = shallowRef<string | null>(null);

  const numberError = (): string => {
    if (descriptor.kind !== 'number') return '';
    if (descriptor.min !== null && descriptor.max !== null)
      return i18n.t('settings.error.range', { min: descriptor.min, max: descriptor.max });
    if (descriptor.min !== null) return i18n.t('settings.error.min', { min: descriptor.min });
    return i18n.t('settings.error.number');
  };
  const rejected = (cause: unknown): string => {
    const reason = isSuiteError(cause) ? cause.data?.['reason'] : undefined;
    const explained = `settings.setting.${key}.error.${String(reason)}`;
    if (typeof reason === 'string' && i18n.te(explained)) return i18n.t(explained);
    return descriptor.kind === 'number'
      ? numberError()
      : i18n.t('settings.error.invalid', { detail: cause instanceof Error ? cause.message : '' });
  };

  async function apply(next: unknown): Promise<boolean> {
    let parsed = next;
    if (descriptor.kind === 'number') {
      const text = String(next).trim();
      parsed = Number(text);
      if (text === '' || !Number.isFinite(parsed)) {
        error.value = numberError();
        return false;
      }
    }
    try {
      await shell.settings.set(key, parsed as Settings[typeof key]);
      error.value = null;
      return true;
    } catch (cause) {
      error.value = rejected(cause);
      return false;
    }
  }

  async function reset(): Promise<void> {
    try {
      shell.settings.settings = await shell.core.client.settings.reset({ keys: [key] });
      error.value = null;
    } catch (cause) {
      error.value = rejected(cause);
    }
  }

  return {
    descriptor,
    value,
    isDefault: computed(() => JSON.stringify(value.value) === fallback),
    error,
    apply,
    reset,
  };
}
