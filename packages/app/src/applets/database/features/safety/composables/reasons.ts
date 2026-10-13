import type { SafetyOrigin, SafetyReason, StatementKind } from '@suite/contracts';

// Plain-word labels for the gate's classification (spec 02 §2.8, 03 §8): locale keys, filled in by the caller's t().

export const kindKey = (kind: StatementKind): string => `safety.kind.${kind}`;

export const reasonKey = (reason: SafetyReason): string => `safety.reason.${reason}`;

export const headingKey = (origin: SafetyOrigin): string => `safety.confirm.heading.${origin}`;

export const actionKey = (origin: SafetyOrigin): string => `safety.confirm.action.${origin}`;

export const originKey = (origin: SafetyOrigin): string => `safety.confirm.origin.${origin}`;
