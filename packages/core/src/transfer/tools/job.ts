import { mkdir, stat } from 'node:fs/promises';

import type { CoreServices, JobHandle } from '#core/services';
import { runTool, type ToolRun } from './run';

// Running a tool inside a job: output into the job log and the progress message, progress in bytes from the input
// piped to it or the output file it writes.

/** How often the size of an output file is polled for progress. */
const POLL_MS = 250;

export async function runToolInJob(
  services: CoreServices,
  job: JobHandle,
  run: Omit<ToolRun, 'signal' | 'onOutput' | 'onInput'> & { name: string },
  progress: { outputFile?: string; total: number | null },
): Promise<void> {
  let last: string | undefined;
  let bytes = 0;
  const report = () =>
    job.progress({
      processed: bytes,
      total: progress.total,
      unit: 'bytes',
      ...(last ? { message: last } : {}),
    });
  const poll = progress.outputFile
    ? setInterval(() => {
        void stat(progress.outputFile!).then(
          (info) => {
            bytes = info.size;
            report();
          },
          () => undefined,
        );
      }, POLL_MS)
    : null;
  try {
    await runTool({
      ...run,
      signal: job.signal,
      onOutput: (line) => {
        if (!line.trim()) return;
        last = line;
        services.logger.info('Tool output', { jobId: job.jobId, tool: run.name, line });
        report();
      },
      onInput: (n) => {
        bytes = n;
        report();
      },
    });
  } finally {
    if (poll) clearInterval(poll);
  }
  if (progress.outputFile) bytes = (await stat(progress.outputFile)).size;
  report();
}

/** The folder for option files, created on first use. */
export async function toolTempDir(services: CoreServices): Promise<string> {
  await mkdir(services.paths.tempDir, { recursive: true, mode: 0o700 });
  return services.paths.tempDir;
}
