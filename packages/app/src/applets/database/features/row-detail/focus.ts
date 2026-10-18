import { shallowRef } from 'vue';

// `rowDetail.show` (database 1.x §4.1) asks the panel to focus its first editable field once it is on screen; the
// panel may not be mounted yet when the command runs.
export const focusRequested = shallowRef(false);
