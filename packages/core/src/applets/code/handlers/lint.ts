import { defineHandlers } from '#core/server/handlers';
import { lint } from '../lint';

// code.lint (query-lens design §5.6): the pre-run lint's findings, which the editor shows as diagnostics.

export default defineHandlers({
  'code.lint': ({ code }) => lint(code),
});
