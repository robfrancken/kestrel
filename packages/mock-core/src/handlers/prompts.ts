import { defineMockHandlers } from '../runtime/define';

export default defineMockHandlers({
  'prompts.respond': ({ promptId, response }, { mock }) => mock.prompts.respond(promptId, response),
});
