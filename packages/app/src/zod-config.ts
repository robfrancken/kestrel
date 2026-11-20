import { config } from 'zod';

// zod checks whether it may compile parsers with `new Function`, and the window's CSP forbids eval, so every window
// logged a script-src violation as it started (hunt 5, F1). Under that CSP zod's interpreted parsers run anyway;
// jitless skips the check. zod reads it as each schema is built, so the app's entry imports this module first.
config({ jitless: true });
