import { shallowRef, type ShallowRef } from 'vue';

// ui-kit has no locale files (WP 5.22): the few words its parts say themselves, such as a close button's name for
// screen readers, come from the app. One set per window, shared by every Vue app in it (features mount dialogs as
// apps of their own), so the app sets it whenever the interface language changes. English until it does.

export interface CommonLabels {
  /** A dialog's or sheet's close button. */
  close: string;
}

const labels = shallowRef<CommonLabels>({ close: 'Close' });

/** The window's labels: parts read them, the app writes them. */
export const useCommonLabels = (): ShallowRef<CommonLabels> => labels;
