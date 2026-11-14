import type { DeployRunState, PromptRequest, ServerJobState } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';

// What the deploy applet's mock tests share: waiting for a run or a job to reach a state, and answering prompts.

/** Resolves with the run once it reaches `state`, polling deploy.runs.get. */
export async function reach(core: CoreClient, deployId: string, state: DeployRunState) {
  const started = Date.now();
  for (;;) {
    const run = await core.deploy.runs.get({ deployId });
    if (run.state === state) return run;
    if (Date.now() - started > 5000) throw new Error(`Deploy ${deployId} is ${run.state}, not ${state}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Resolves with the job once it reaches `state`, polling deploy.jobs.get. */
export async function finished(core: CoreClient, jobId: string, state: ServerJobState = 'succeeded') {
  const started = Date.now();
  for (;;) {
    const job = await core.deploy.jobs.get({ jobId });
    if (job.state === state) return job;
    if (Date.now() - started > 5000) throw new Error(`Job ${jobId} is ${job.state}, not ${state}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Confirms every confirm prompt, typing what a typed one expects; records the prompts. */
export function confirmAll(core: CoreClient): { off: () => void; seen: PromptRequest[] } {
  const seen: PromptRequest[] = [];
  const off = core.on('prompt.request', (prompt) => {
    seen.push(prompt);
    if (prompt.kind === 'confirm')
      void core.prompts.respond({
        promptId: prompt.promptId,
        response: {
          kind: 'confirm',
          confirmed: true,
          ...(prompt.typed ? { typedText: prompt.typed.expected } : {}),
        },
      });
  });
  return { off, seen };
}
