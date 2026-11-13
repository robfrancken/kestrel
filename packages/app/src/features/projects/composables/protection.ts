import { RUNGS, type EffectiveSafetyPolicy, type RiskClass } from '@suite/contracts';
import type { CommonStatusTone } from '@suite/ui-kit';
import { Lock, ShieldAlert, ShieldCheck } from '@lucide/vue';
import type { Component } from 'vue';

// An environment's protection as one or two short sentences (UI design pass, UI-9, board ProjPage): what asks first
// before changes, deletions and deploys, grouped by how careful it is, lightest first. From the effective policy, so a
// team's floor shows too.

const SUBJECTS: readonly (readonly [RiskClass, string])[] = [
  ['write', 'changes'],
  ['destructive', 'deletions'],
  ['deploy', 'deploys'],
];

/** The protection in two words (board ProjPage v2): code runs start read-only, changes run freely, or they ask first. */
export type ProtectionLevel = 'readOnly' | 'free' | 'asks';

export function protectionLevel(policy: Pick<EffectiveSafetyPolicy, 'rungs' | 'flags'>): ProtectionLevel {
  if (policy.flags.readOnlyByDefault) return 'readOnly';
  return policy.rungs.write === 'allow' ? 'free' : 'asks';
}

/** Each level's badge: its icon and tone (the Projects page and the environment menu). */
export const LEVEL_BADGE: Record<ProtectionLevel, { icon: Component; tone: CommonStatusTone }> = {
  free: { icon: ShieldCheck, tone: 'success' },
  asks: { icon: ShieldAlert, tone: 'warning' },
  readOnly: { icon: Lock, tone: 'danger' },
};

type Translate = (key: string, params?: Record<string, unknown>) => string;

export function protectionSentence(
  policy: Pick<EffectiveSafetyPolicy, 'rungs' | 'flags'>,
  t: Translate,
  locale: string,
): string {
  const list = new Intl.ListFormat(locale, { type: 'conjunction' });
  const sentences = policy.flags.readOnlyByDefault ? [t('projects.protection.readOnly')] : [];
  for (const rung of RUNGS) {
    const subjects = SUBJECTS.filter(([riskClass]) => policy.rungs[riskClass] === rung).map(([, subject]) =>
      t(`projects.protection.subject.${subject}`),
    );
    if (subjects.length === 0) continue;
    const named = list.format(subjects);
    sentences.push(
      t(`projects.protection.rung.${rung}`, {
        subjects: named.charAt(0).toLocaleUpperCase(locale) + named.slice(1),
      }),
    );
  }
  return sentences.join(' ');
}
