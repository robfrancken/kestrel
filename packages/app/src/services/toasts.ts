import { toast } from 'vue-sonner';

import type { ToastService } from '../shell/types';

type Translate = (key: string, params?: Record<string, unknown>) => string;

/** How long a toast stays (UI-14, board "Toasts"): 5 seconds; an error stays until it is closed. */
const DURATION = 5000;

/**
 * Toasts through Sonner (spec 03 §1); `CommonSonner` in App.vue renders them, bottom right, at most three at a time
 * (Sonner's own default). A toast is for something that just happened because of you: one line and at most one action
 * (UI-14). A reason joins the title on that line ("Couldn't copy the file: the folder is read-only."), never a second
 * line under it. An error keeps a close button and stays until it is closed, so it can't vanish before it is read.
 */
export function createToasts(t: Translate): ToastService {
  return {
    show({ kind, title, reason, action }) {
      const error = kind === 'error';
      const why = reason?.replace(/\s+/g, ' ').trim();
      const line = why ? t('shell.toast.reason', { title: title.replace(/\.$/, ''), reason: why }) : title;
      toast[kind](line, {
        duration: error ? Number.POSITIVE_INFINITY : DURATION,
        closeButton: error,
        ...(action === undefined ? {} : { action: { label: action.label, onClick: () => action.run() } }),
      });
    },
  };
}
