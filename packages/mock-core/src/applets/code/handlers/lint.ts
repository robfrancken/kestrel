import { defineMockHandlers } from '#mock-core/runtime/define';
import { lint } from '../lint';

// code.lint (query-lens design §5.6): advisory findings for the editor; a finding never blocks a run by itself.

export default defineMockHandlers({ 'code.lint': ({ code }) => lint(code) });
