import { runtimeInternals } from '../runtime/internals';
import { defineHandlers } from '../server/handlers';

// prompts.* (spec 02 §5.7). A window answers only the prompts sent to it.
export default defineHandlers({
  'prompts.respond': ({ promptId, response }, { services, origin }) =>
    runtimeInternals(services).prompts.respond(origin, promptId, response),
});
