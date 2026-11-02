import path from 'node:path';

import {
  isSecretKeyName,
  isSuiteError,
  suiteError,
  type KubeContext,
  type KubeTarget,
} from '@suite/contracts';
import { z } from 'zod';

import type { Invocation } from '#core/runtime/pre-connect/command';
import { runInvocation, type RunDeps, type RunResult } from '#core/runtime/pre-connect/run';
import { redactSecretShapes } from '#core/util/redact';
import { kubectlEnvironment, toolCwd } from './env';
import { cloudToolFailed } from './errors';
import type { CloudToolLaunch } from './tools';
import { pickerProblems } from './validate';

// The Kubernetes pickers (WP 5.19 §3.3): a kubeconfig's contexts, a context's namespaces and a namespace's pods and
// services, each one `kubectl` run with its own environment, a 15 s timeout and its output capped at 4 MiB, parsed with
// a schema and never logged. The core reads only names, the cluster's server URL and an `exec` user's command; an
// `exec` plugin's arguments after a secret-named flag are masked before they reach the renderer (approval change 8),
// and `exec.env`, tokens and certificates are never read. `kubeContexts` runs no plugin: `config view` reads the file.

const ONE_SHOT_MS = 15_000;
const OUTPUT_CAP = 4 * 1024 * 1024;
const MASK = '••••';
const MAX_TARGETS = 1000;

export interface KubeOneShotDeps {
  signal: AbortSignal;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
  /** Default `runInvocation`. */
  run?: (invocation: Invocation, deps: RunDeps) => Promise<RunResult>;
}

/** The kubeconfig and context arguments, each one `--name=value` (they passed pickerProblems). */
export const scopeArgs = (kubeconfig: string | null, context: string | null | undefined): string[] => [
  ...(kubeconfig === null ? [] : [`--kubeconfig=${kubeconfig}`]),
  ...(context ? [`--context=${context}`] : []),
];

/** Runs `kubectl <args>` once and answers its stdout; a failure is classified by §3.9's rows. */
export async function kubectlOnce(
  kubectl: CloudToolLaunch,
  args: readonly string[],
  deps: KubeOneShotDeps,
): Promise<string> {
  const platform = deps.platform ?? process.platform;
  const env = kubectlEnvironment({
    ...(deps.env ? { env: deps.env } : {}),
    platform,
    ...(deps.home ? { home: deps.home } : {}),
  });
  const pathName = Object.keys(env).find(
    (name) => (platform === 'win32' ? name.toUpperCase() : name) === 'PATH',
  );
  try {
    const { stdout } = await (deps.run ?? runInvocation)(
      {
        program: kubectl.program,
        args: [...kubectl.prefixArgs, ...args],
        env: {},
        dbEnv: {},
        pathEnv: pathName === undefined ? '' : (env[pathName] ?? ''),
        cwd: toolCwd(kubectl, platform) ?? deps.home ?? process.cwd(),
        output: 'none',
        timeoutMs: ONE_SHOT_MS,
      },
      { signal: deps.signal, scrubValues: [], baseEnv: env, phase: 'tunnel', outputCap: OUTPUT_CAP },
    );
    return stdout;
  } catch (error) {
    if (!isSuiteError(error) || error.code !== 'TOOL_FAILED') throw error;
    if (/printed more than/.test(error.message))
      throw suiteError('TOOL_FAILED', `kubectl printed more than ${OUTPUT_CAP / 1024 / 1024} MiB`, {
        data: { phase: 'tunnel', tool: 'kubectl', reason: 'badOutput' },
      });
    const exitCode = (error.data as { exitCode?: number | null } | undefined)?.exitCode ?? null;
    const failure = cloudToolFailed('kubectl', 'tunnel', error.detail ?? '', exitCode);
    throw suiteError(failure.code, failure.message, { ...failure });
  }
}

/** Parses kubectl's JSON with `schema`; anything else is TOOL_FAILED `badOutput`. */
export function parseKubectl<T>(stdout: string, schema: z.ZodType<T>): T {
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    value = undefined;
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success)
    throw suiteError('TOOL_FAILED', "kubectl's answer wasn't what was expected", {
      data: { phase: 'tunnel', tool: 'kubectl', reason: 'badOutput' },
    });
  return parsed.data;
}

/** Refuses parameters that would read as an option or a file before anything runs (Review of #490, L5). */
export function refusePickerProblems(
  params: Parameters<typeof pickerProblems>[0],
  platform: NodeJS.Platform,
): void {
  const problems = pickerProblems(params, platform);
  const first = problems[0];
  if (first)
    throw suiteError('INVALID_INPUT', `${first.field} isn't valid`, {
      data: { reason: 'cloudField', problems },
    });
}

/** An `exec` plugin's arguments with the value after each secret-named flag masked (`--flag value`, `--flag=value`). */
export function maskExecArgs(args: readonly string[]): string[] {
  const flagName = (arg: string): string | null => /^--?([A-Za-z0-9][A-Za-z0-9_.-]*)$/.exec(arg)?.[1] ?? null;
  const masked: string[] = [];
  let maskNext = false;
  for (const arg of args) {
    if (maskNext) {
      masked.push(MASK);
      maskNext = false;
      continue;
    }
    const joined = /^(--?[A-Za-z0-9][A-Za-z0-9_.-]*)=/.exec(arg);
    if (joined?.[1] && isSecretKeyName(joined[1].replace(/^-+/, ''))) {
      masked.push(`${joined[1]}=${MASK}`);
      continue;
    }
    const name = flagName(arg);
    if (name !== null && isSecretKeyName(name)) maskNext = true;
    masked.push(redactSecretShapes(arg));
  }
  return masked;
}

const named = z.object({ name: z.string().max(253) });
const ConfigSchema = z.object({
  'current-context': z.string().max(253).optional().nullable(),
  contexts: z
    .array(
      named.extend({
        context: z
          .object({
            cluster: z.string().max(253).optional().nullable(),
            user: z.string().max(253).optional().nullable(),
            namespace: z.string().max(63).optional().nullable(),
          })
          .optional()
          .nullable(),
      }),
    )
    .max(500)
    .optional()
    .nullable(),
  users: z
    .array(
      named.extend({
        // Only the exec plugin's command and arguments are read: never its env, a token or a certificate.
        user: z
          .object({
            exec: z
              .object({
                command: z.string().max(4096),
                args: z.array(z.string().max(1024)).max(40).optional().nullable(),
              })
              .optional()
              .nullable(),
          })
          .optional()
          .nullable(),
      }),
    )
    .max(500)
    .optional()
    .nullable(),
  clusters: z
    .array(
      named.extend({
        cluster: z
          .object({ server: z.string().max(2048).optional() })
          .optional()
          .nullable(),
      }),
    )
    .max(500)
    .optional()
    .nullable(),
});
export type KubeConfigView = z.infer<typeof ConfigSchema>;

/** `kubectl config view --output=json` (redacted by kubectl), parsed for names only. */
export async function kubeConfigView(
  kubectl: CloudToolLaunch,
  args: { kubeconfig: string | null; context?: string | null; minify?: boolean },
  deps: KubeOneShotDeps,
): Promise<KubeConfigView> {
  const stdout = await kubectlOnce(
    kubectl,
    [
      'config',
      'view',
      '--output=json',
      ...(args.minify ? ['--minify'] : []),
      ...scopeArgs(args.kubeconfig, args.context),
    ],
    deps,
  );
  return parseKubectl(stdout, ConfigSchema);
}

/** A kubeconfig's contexts, each with its cluster, namespace, whether it's current, and an `exec` user's sign-in. */
export async function kubeContexts(
  kubectl: CloudToolLaunch,
  params: { kubeconfig: string | null },
  deps: KubeOneShotDeps,
): Promise<{ contexts: KubeContext[] }> {
  refusePickerProblems(params, deps.platform ?? process.platform);
  const view = await kubeConfigView(kubectl, params, deps);
  const users = new Map((view.users ?? []).map((user) => [user.name, user.user?.exec ?? null]));
  const contexts = (view.contexts ?? []).map((entry): KubeContext => {
    const exec = entry.context?.user ? (users.get(entry.context.user) ?? null) : null;
    return {
      name: entry.name,
      cluster: entry.context?.cluster ?? null,
      namespace: entry.context?.namespace ?? null,
      current: entry.name === view['current-context'],
      signIn: exec
        ? { command: path.basename(exec.command.replaceAll('\\', '/')), args: maskExecArgs(exec.args ?? []) }
        : null,
    };
  });
  return { contexts };
}

const ItemsSchema = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item).max(MAX_TARGETS * 2) });
const MetaName = z.object({ metadata: z.object({ name: z.string().max(253) }) });

/** A context's namespaces; RBAC's Forbidden gives `listable: false`, so the form falls back to typing one. */
export async function kubeNamespaces(
  kubectl: CloudToolLaunch,
  params: { kubeconfig: string | null; context: string | null },
  deps: KubeOneShotDeps,
): Promise<{ namespaces: string[]; listable: boolean }> {
  refusePickerProblems(params, deps.platform ?? process.platform);
  try {
    const stdout = await kubectlOnce(
      kubectl,
      [
        'get',
        'namespaces',
        '--output=json',
        '--request-timeout=10s',
        ...scopeArgs(params.kubeconfig, params.context),
      ],
      deps,
    );
    const { items } = parseKubectl(stdout, ItemsSchema(MetaName));
    return { namespaces: items.map((item) => item.metadata.name).slice(0, MAX_TARGETS), listable: true };
  } catch (error) {
    if (isSuiteError(error) && (error.data as { reason?: string } | undefined)?.reason === 'denied')
      return { namespaces: [], listable: false };
    throw error;
  }
}

const ServiceSchema = MetaName.extend({
  spec: z
    .object({
      ports: z
        .array(
          z.object({
            port: z.number().int().min(1).max(65535),
            name: z.string().max(63).optional().nullable(),
          }),
        )
        .max(64)
        .optional()
        .nullable(),
    })
    .optional(),
});
const PodSchema = MetaName.extend({
  spec: z
    .object({
      containers: z
        .array(
          z.object({
            ports: z
              .array(
                z.object({
                  containerPort: z.number().int().min(1).max(65535),
                  name: z.string().max(63).optional().nullable(),
                }),
              )
              .max(64)
              .optional()
              .nullable(),
          }),
        )
        .max(64)
        .optional(),
    })
    .optional(),
});

/** A namespace's services with their ports, then its running pods with their containers' ports; at most 1,000. */
export async function kubeTargets(
  kubectl: CloudToolLaunch,
  params: { kubeconfig: string | null; context: string | null; namespace: string },
  deps: KubeOneShotDeps,
): Promise<{ targets: KubeTarget[] }> {
  refusePickerProblems(params, deps.platform ?? process.platform);
  const scope = [
    `--namespace=${params.namespace}`,
    '--output=json',
    '--request-timeout=10s',
    ...scopeArgs(params.kubeconfig, params.context),
  ];
  const services = parseKubectl(
    await kubectlOnce(kubectl, ['get', 'services', ...scope], deps),
    ItemsSchema(ServiceSchema),
  );
  const pods = parseKubectl(
    await kubectlOnce(kubectl, ['get', 'pods', '--field-selector=status.phase=Running', ...scope], deps),
    ItemsSchema(PodSchema),
  );
  const targets: KubeTarget[] = [
    ...services.items.map((service): KubeTarget => ({
      kind: 'service',
      name: service.metadata.name,
      ports: (service.spec?.ports ?? []).map((p) => ({ port: p.port, name: p.name ?? null })),
    })),
    ...pods.items.map((pod): KubeTarget => ({
      kind: 'pod',
      name: pod.metadata.name,
      ports: (pod.spec?.containers ?? [])
        .flatMap((container) => container.ports ?? [])
        .slice(0, 64)
        .map((p) => ({ port: p.containerPort, name: p.name ?? null })),
    })),
  ];
  return { targets: targets.slice(0, MAX_TARGETS) };
}
