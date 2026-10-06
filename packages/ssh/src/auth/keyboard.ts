import type { KeyboardInteractiveCallback, Prompt } from 'ssh2';

import type { SshTunnelOptions } from '../types';

/**
 * ssh2's keyboard-interactive `prompt`, relaying each round (a 2FA server sends several) to the options'
 * callback. A cancelled prompt (null) answers nothing, which makes the server fail this method.
 */
export function keyboardPrompt(
  hop: number,
  ask: SshTunnelOptions['keyboardInteractive'],
  debug: (message: string) => void,
) {
  return (
    name: string,
    instructions: string,
    _lang: string,
    prompts: Prompt[],
    finish: KeyboardInteractiveCallback,
  ) => {
    const request = {
      name,
      instructions,
      prompts: prompts.map(({ prompt, echo }) => ({ prompt, echo: echo === true })),
    };
    debug(`keyboard-interactive: ${prompts.length} prompt(s)`);
    ask(hop, request).then(
      (answers) => finish(answers ?? []),
      () => finish([]),
    );
  };
}
