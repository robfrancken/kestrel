import { z } from 'zod';

import { method, NoParams, type ParamsOf, type ResultOf } from './catalog';

// Spec 02 §5.21: methods the core calls on the main process over its parent port. The renderer cannot reach them.

export const SecretStorageStatusSchema = z.object({
  available: z.boolean(),
  backend: z.string(),
  weak: z.boolean(),
});

export const MAIN_METHODS = {
  'main.secrets.encrypt': method(
    z.object({ plaintext: z.string() }),
    z.object({ ciphertext: z.string() }),
    '1.8',
  ),
  'main.secrets.decrypt': method(
    z.object({ ciphertext: z.string() }),
    z.object({ plaintext: z.string() }),
    '1.8',
  ),
  'main.secrets.status': method(NoParams, SecretStorageStatusSchema, '1.8'),
} as const;

/** The main process exposes no events to the core. */
export const MAIN_EVENTS = {} as const;

export type MainMethodName = keyof typeof MAIN_METHODS;
export type MainMethods = {
  [M in MainMethodName]: {
    params: ParamsOf<typeof MAIN_METHODS, M>;
    result: ResultOf<typeof MAIN_METHODS, M>;
  };
};
