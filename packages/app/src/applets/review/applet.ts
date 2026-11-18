import { ClipboardCheck } from '@lucide/vue';

import { defineApplet } from '#app/shell/types';

// The review applet (review design §4): pick an open pull request, work its checklist against a running copy, and sign
// it off on GitHub. Its one feature, pulls, lives in ./features/ (spec 03 §5). Rail order is the journey order of the
// coordinator's approval: after sites (3), before deploy (5).
export default defineApplet({
  id: 'review',
  title: 'review.title',
  icon: ClipboardCheck,
  order: 4,
});
