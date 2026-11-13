import { toast } from 'vue-sonner';

import type { ToastService } from '../shell/types';

/** How long a toast stays (UI-14, board "Toasts"): 5 seconds; an error stays until it is closed. */
const DURATION = 5000;

/**
 * Toasts through Sonner (spec 03 §1); `CommonSonner` in App.vue renders them, bottom right, at most three at a time
 * (Sonner's own default). A toast is for something that just happened because of you: one line and at most one action
 * (UI-14). An error keeps a close button and stays until it is closed, so it can't vanish before it is read.
 */
export function createToasts(): ToastService {
  return {
    show({ kind, title, description, action }) {
      const error = kind === 'error';
      toast[kind](title, {
        duration: error ? Number.POSITIVE_INFINITY : DURATION,
        closeButton: error,
        ...(description === undefined ? {} : { description }),
        ...(action === undefined ? {} : { action: { label: action.label, onClick: () => action.run() } }),
      });
    },
  };
}
