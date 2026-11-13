import { toast } from 'vue-sonner';

import type { ToastService } from '../shell/types';

/** Toasts through Sonner (spec 03 §1); `CommonSonner` in App.vue renders them. */
export function createToasts(): ToastService {
  return {
    show({ kind, title, description, action }) {
      toast[kind](title, {
        ...(description === undefined ? {} : { description }),
        ...(action === undefined ? {} : { action: { label: action.label, onClick: () => action.run() } }),
      });
    },
  };
}
