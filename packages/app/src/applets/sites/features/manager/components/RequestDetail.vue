<script setup lang="ts">
import type { CapturedRequest, Site } from '@suite/contracts';
import { Copy, FileCode } from '@lucide/vue';
import {
  CommonBadge,
  CommonButton,
  CommonTabs,
  CommonTabsContent,
  CommonTabsList,
  CommonTabsTrigger,
} from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { curlOf, editorPath, methodClass, multipartParts, statusTone } from '../composables/requests';
import RequestQueries from './RequestQueries.vue';

// One captured request (capture and snapshot design §8.4; UI design pass v2, board OutRequests): the method in its
// colour, the path, the status as a badge and the time in grey, then segmented tabs: Request, Response, Queries,
// Logs, Exceptions, Mail and Jobs. Every body, log and mail is shown as text, never rendered: HTML appears as its source, in a <pre>, with no
// v-html and no frame. Copy as cURL leaves out every redacted header. Exceptions the app reports with its own report()
// skip the recorder, which the Exceptions tab says.
const props = defineProps<{ request: CapturedRequest; site: Site }>();
const { t } = useI18n();
const ctx = useShell();
const TABS = ['request', 'response', 'queries', 'logs', 'exceptions', 'mail', 'jobs'] as const;

async function copyCurl(): Promise<void> {
  const origin = (props.site.url ?? props.site.directUrl ?? 'http://localhost').replace(/\/+$/, '');
  await ctx.platform.clipboard.writeText(curlOf(props.request, origin));
  ctx.toasts.show({ kind: 'success', title: t('sites.requests.curlCopied') });
}

function open(file: string | null, line: number | null): void {
  if (file === null) return;
  void ctx.commands
    .execute('shell.openInEditor', {
      payload: { path: editorPath(props.site.rootPath, file), ...(line === null ? {} : { line }) },
    })
    .catch(() => undefined);
}

const count = (tab: (typeof TABS)[number]): number | null => {
  const { counts } = props.request;
  if (tab === 'queries') return counts.queries;
  if (tab === 'logs') return counts.logs;
  if (tab === 'exceptions') return counts.errors;
  if (tab === 'mail') return counts.mail;
  if (tab === 'jobs') return counts.jobs;
  return null;
};
</script>

<template>
  <section class="flex min-h-0 flex-1 flex-col" data-testid="sites.requests.detail">
    <header class="flex flex-wrap items-center gap-2 px-4 pt-3.5 pb-2">
      <span class="font-mono text-base font-semibold" :class="methodClass(request.method)">{{
        request.method
      }}</span>
      <span class="min-w-0 truncate font-mono text-base" :title="request.path">{{ request.path }}</span>
      <CommonBadge :tone="statusTone(request.status)" :dot="false">{{
        request.status ?? t('sites.requests.noStatus')
      }}</CommonBadge>
      <span v-if="request.ms !== null" class="text-text-2 text-xs tabular-nums">{{
        t('sites.requests.ms', { ms: Math.round(request.ms) })
      }}</span>
      <span class="flex-1" />
      <span v-if="request.visitor" class="text-text-3">{{
        t('sites.requests.visitor', { visitor: request.visitor })
      }}</span>
      <CommonButton size="xs" variant="ghost" data-testid="sites.requests.copyCurl" @click="copyCurl">
        <Copy class="size-3" aria-hidden="true" />
        {{ t('sites.requests.copyCurl') }}
      </CommonButton>
    </header>
    <CommonTabs default-value="request" class="flex min-h-0 flex-1 flex-col gap-0">
      <CommonTabsList variant="segmented" class="mx-4 mt-1 self-start">
        <CommonTabsTrigger
          v-for="tab in TABS"
          :key="tab"
          :value="tab"
          :data-testid="`sites.requests.detail.tab.${tab}`"
          >{{
            count(tab) === null
              ? t(`sites.requests.tab.${tab}`)
              : t('sites.requests.tabCount', { tab: t(`sites.requests.tab.${tab}`), n: count(tab) })
          }}</CommonTabsTrigger
        >
      </CommonTabsList>

      <CommonTabsContent
        value="request"
        class="grid min-h-0 flex-1 content-start gap-3 overflow-auto p-3 text-xs"
      >
        <table v-if="request.query.length > 0" class="w-full" data-testid="sites.requests.request.query">
          <tr v-for="(pair, index) in request.query" :key="index">
            <th class="text-text-2 w-48 pr-2 text-left align-top font-mono font-normal">{{ pair.key }}</th>
            <td class="font-mono break-all">{{ pair.value }}</td>
          </tr>
        </table>
        <table class="w-full" data-testid="sites.requests.request.headers">
          <tr v-for="(header, index) in request.request.headers" :key="index">
            <th class="text-text-2 w-48 pr-2 text-left align-top font-mono font-normal">{{ header[0] }}</th>
            <td class="font-mono break-all">{{ header[1] }}</td>
          </tr>
        </table>
        <template v-if="request.request.body">
          <table
            v-if="request.request.body.text !== null && multipartParts(request.request.body.text)"
            class="w-full"
            data-testid="sites.requests.request.parts"
          >
            <tr v-for="(part, index) in multipartParts(request.request.body.text)" :key="index">
              <th class="text-text-2 w-48 pr-2 text-left align-top font-mono font-normal">{{ part.name }}</th>
              <td class="font-mono break-all">
                {{
                  'value' in part
                    ? part.value
                    : t('sites.requests.part', { file: part.file, type: part.type, size: part.size })
                }}
              </td>
            </tr>
          </table>
          <pre
            v-else-if="request.request.body.text !== null"
            class="bg-surface-2 overflow-x-auto rounded-sm p-2 font-mono whitespace-pre-wrap"
            data-testid="sites.requests.request.body"
            >{{ request.request.body.text }}</pre>
          <p v-else class="text-text-3">
            {{
              t('sites.requests.bodyNotKept', {
                type: request.request.body.type,
                bytes: request.request.body.bytes,
              })
            }}
          </p>
          <p v-if="request.request.body.truncated" class="text-text-3">
            {{ t('sites.requests.bodyTruncated') }}
          </p>
        </template>
      </CommonTabsContent>

      <CommonTabsContent
        value="response"
        class="grid min-h-0 flex-1 content-start gap-3 overflow-auto p-3 text-xs"
      >
        <p v-if="request.response === null" class="text-text-3">{{ t('sites.requests.noResponse') }}</p>
        <template v-else>
          <table class="w-full" data-testid="sites.requests.response.headers">
            <tr v-for="(header, index) in request.response.headers" :key="index">
              <th class="text-text-2 w-48 pr-2 text-left align-top font-mono font-normal">{{ header[0] }}</th>
              <td class="font-mono break-all">{{ header[1] }}</td>
            </tr>
          </table>
          <template v-if="request.response.body">
            <pre
              v-if="request.response.body.text !== null"
              class="bg-surface-2 overflow-x-auto rounded-sm p-2 font-mono whitespace-pre-wrap"
              data-testid="sites.requests.response.body"
              >{{ request.response.body.text }}</pre>
            <p v-else class="text-text-3">
              {{
                t('sites.requests.bodyNotKept', {
                  type: request.response.body.type,
                  bytes: request.response.body.bytes,
                })
              }}
            </p>
            <p v-if="request.response.body.truncated" class="text-text-3">
              {{ t('sites.requests.bodyTruncated') }}
            </p>
          </template>
        </template>
      </CommonTabsContent>

      <CommonTabsContent value="queries" class="min-h-0 flex-1 overflow-auto">
        <RequestQueries :request="request" :site="site" />
      </CommonTabsContent>

      <CommonTabsContent
        value="logs"
        class="grid min-h-0 flex-1 content-start gap-2 overflow-auto p-3 text-xs"
      >
        <p v-if="request.logs.length === 0" class="text-text-3">{{ t('sites.requests.noLogs') }}</p>
        <div v-for="(log, index) in request.logs" :key="index" :data-testid="`sites.requests.log.${index}`">
          <p class="text-text-2">{{ `${log.level} · ${log.channel ?? ''} · ${log.at}` }}</p>
          <pre class="font-mono whitespace-pre-wrap">{{ log.message }}</pre>
          <pre v-if="log.context" class="text-text-2 font-mono whitespace-pre-wrap">{{ log.context }}</pre>
        </div>
      </CommonTabsContent>

      <CommonTabsContent
        value="exceptions"
        class="grid min-h-0 flex-1 content-start gap-3 overflow-auto p-3 text-xs"
      >
        <p class="text-text-3" data-testid="sites.requests.exceptions.note">
          {{ t('sites.requests.ownReport') }}
        </p>
        <div
          v-for="(exception, index) in request.exceptions"
          :key="index"
          :data-testid="`sites.requests.exception.${index}`"
        >
          <p class="font-mono font-semibold">{{ exception.class }}</p>
          <pre class="font-mono whitespace-pre-wrap">{{ exception.message }}</pre>
          <CommonButton
            v-if="exception.file"
            size="xs"
            variant="ghost"
            :data-testid="`sites.requests.exception.${index}.open`"
            @click="open(exception.file, exception.line)"
          >
            <FileCode class="size-3" aria-hidden="true" />
            {{ `${exception.file}:${exception.line ?? ''}` }}
          </CommonButton>
          <ol class="grid gap-0.5 pl-4">
            <li v-for="(frame, at) in exception.trace" :key="at">
              <button
                type="button"
                class="focus-visible:ring-ring text-text-2 rounded-sm font-mono outline-none hover:underline focus-visible:ring-2"
                :data-testid="`sites.requests.exception.${index}.frame.${at}`"
                @click="open(frame.file, frame.line)"
              >
                {{ `${frame.file ?? ''}:${frame.line ?? ''} ${frame.call}` }}
              </button>
            </li>
          </ol>
        </div>
      </CommonTabsContent>

      <CommonTabsContent
        value="mail"
        class="grid min-h-0 flex-1 content-start gap-3 overflow-auto p-3 text-xs"
      >
        <p v-if="request.mail.length === 0" class="text-text-3">{{ t('sites.requests.noMail') }}</p>
        <div
          v-for="(mail, index) in request.mail"
          :key="index"
          class="grid gap-1"
          :data-testid="`sites.requests.mail.${index}`"
        >
          <p class="font-semibold">{{ mail.subject ?? t('sites.requests.noSubject') }}</p>
          <p class="text-text-2">
            {{ t('sites.requests.mailTo', { from: mail.from.join(', '), to: mail.to.join(', ') }) }}
          </p>
          <pre v-if="mail.text" class="font-mono whitespace-pre-wrap">{{ mail.text }}</pre>
          <p v-if="mail.html" class="text-text-3">{{ t('sites.requests.htmlSource') }}</p>
          <pre
            v-if="mail.html"
            class="bg-surface-2 overflow-x-auto rounded-sm p-2 font-mono whitespace-pre-wrap"
            :data-testid="`sites.requests.mail.${index}.html`"
            >{{ mail.html }}</pre>
          <p v-for="(file, at) in mail.attachments" :key="at" class="text-text-2">
            {{ t('sites.requests.attachment', { name: file.name, type: file.type, size: file.size }) }}
          </p>
        </div>
      </CommonTabsContent>

      <CommonTabsContent
        value="jobs"
        class="grid min-h-0 flex-1 content-start gap-1 overflow-auto p-3 text-xs"
      >
        <p v-if="request.jobs.length === 0" class="text-text-3">{{ t('sites.requests.noJobs') }}</p>
        <p
          v-for="(job, index) in request.jobs"
          :key="index"
          class="font-mono"
          :data-testid="`sites.requests.job.${index}`"
        >
          {{
            t('sites.requests.job', {
              job: job.job,
              queue: job.queue ?? '',
              connection: job.connection ?? '',
            })
          }}
        </p>
      </CommonTabsContent>
    </CommonTabs>
  </section>
</template>
