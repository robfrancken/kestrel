import { createQueuedPrompt, type QueuedPrompt, type QueuedRequest } from '../composables/close-prompt';
import type { ParamField } from './fields';
import type { ParamDraft } from './values';

// The values dialog's question (WP 5.13, plan §2.3): the rows to fill in; the answer is the drafts by key, or null
// when the user cancelled. One dialog shows at a time.

export type ParamsAnswer = Record<string, ParamDraft> | null;
export type ParamsRequest = QueuedRequest<{ fields: ParamField[] }, ParamsAnswer>;
export type ParamsPrompt = QueuedPrompt<{ fields: ParamField[] }, ParamsAnswer>;

export const createParamsPrompt = (onAsk?: () => void): ParamsPrompt =>
  createQueuedPrompt<{ fields: ParamField[] }, ParamsAnswer>(onAsk);
