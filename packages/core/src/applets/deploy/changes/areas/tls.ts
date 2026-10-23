import { brand } from '@suite/brand';
import {
  DEPLOY_DOMAIN_PATTERN,
  suiteError,
  type ServerChangeRequest,
  type ServerChangeWarning,
} from '@suite/contracts';

import type { AreaInput, AreaModule, LinkedEnvironment, PlannedFile } from '../area';
import { checked, loadTemplate } from '../templates';
import { command, environmentOf, noSite, servedBy, siteApply, siteNames, siteOf, toolMissing } from './site';

// TLS (deploy Phase 2 plan §3.4, D10, DEPLOY-25): Let's Encrypt through certbot on the Server, HTTP-01 through the
// site's ACME folder, which the site serves on port 80. Issuing runs `certbot certonly --webroot` before any file
// changes, so a failed issue changes nothing; then the site is applied with its TLS block and the renewal hook, which
// reloads nginx after each renewal by certbot's own timer. Removing applies the site without the block, then deletes
// the certificate once nginx no longer names it. {brand} never reads a private key and reaches no ACME server: the
// Server does. The Let's Encrypt email is optional (Q6) and only ever in certbot's argv: the change set a window or a
// job record sees has it masked (storedChangeSet), and no record keeps it. The pre-check runs on the Server, which
// resolves the domains and lists its own addresses: a domain that resolves elsewhere is a warning (a cloud Server's
// public address is often not on its interface), and Let's Encrypt must reach port 80 from outside.

type TlsRequest = Extract<ServerChangeRequest, { area: 'tls' }>;

const exe = brand.executableName;
/** One hook for every site on the Server (a renewal reloads nginx once), root's and executable (§3.4). */
export const RENEWAL_HOOK = `/etc/letsencrypt/renewal-hooks/deploy/${exe}-reload-nginx`;
const ACME_ROOT = `/var/lib/${exe}/acme`;
/** Where certbot on the Server goes: Let's Encrypt's ACME endpoint. */
const ACME_ENDPOINT = 'acme-v02.api.letsencrypt.org';
const HOOK_BODY = loadTemplate('tls-renewal-hook.sh');

/** An email certbot's argv takes as one word (§4.2): no leading `-`, no space, quote or control character. */
const EMAIL =
  /^(?=.{3,254}$)[A-Za-z0-9_][A-Za-z0-9._%+-]*@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;

/** The site's domains, each checked as nginx and certbot take it: lowercase LDH, no wildcard (§4.2). */
const domainsOf = (environment: LinkedEnvironment): string[] =>
  siteOf(environment).domains.map((domain, n) => checked(`site.domains.${n}`, domain, DEPLOY_DOMAIN_PATTERN));

/** Whether a domain resolves, on the Server, to none of its own addresses; unknown without the Server's answer. */
function notHere(domains: readonly string[], dns: AreaInput<TlsRequest>['dns']): boolean {
  if (dns === undefined) return false;
  const here = new Set(dns.addresses.map((address) => address.toLowerCase()));
  return domains.some(
    (domain) => !(dns.resolved.get(domain) ?? []).some((address) => here.has(address.toLowerCase())),
  );
}

const hookFile: PlannedFile = {
  kind: 'file',
  path: RENEWAL_HOOK,
  owner: 'root',
  group: 'root',
  mode: '0755',
  body: HOOK_BODY,
  label: null,
};

export const tls: AreaModule<TlsRequest> = {
  reads(request, linked) {
    const environment = environmentOf(linked);
    return {
      paths: [siteNames(environment.settings.path).available, RENEWAL_HOOK],
      // The site is applied again, pool and all, so its files run as the app's user.
      appUser: true,
      managed: true,
      certificates: true,
      resolve: request.action === 'issue' ? domainsOf(environment) : [],
    };
  },

  plan(input) {
    const { request, server, probe } = input;
    const environment = environmentOf(input.environment);
    const site = siteOf(environment);
    const names = siteNames(environment.settings.path);
    if (request.action === 'remove') {
      if (!input.certificates)
        throw suiteError('TOOL_FAILED', `certbot couldn’t list the certificates on ${server.name}.`, {
          hint: 'Run sudo certbot certificates on the Server to see why, then try again.',
        });
      const issued = input.certificates.some((certificate) => certificate.name === names.name);
      return {
        riskClass: 'write',
        operations: siteApply(input, {
          tls: false,
          acmeFolder: false,
          after: issued
            ? [command('remove', 'certbot', 'delete', '--cert-name', names.name, '--non-interactive')]
            : [],
        }),
      };
    }
    if (site.tls !== 'letsencrypt')
      throw noSite(
        environment,
        'asks for no TLS (site.tls is none)',
        'Set site.tls to letsencrypt in the project file.',
      );
    if (probe.tools.certbot === null)
      throw toolMissing(
        `certbot isn’t installed on ${server.name}`,
        'Install certbot on the Server (apt-get install certbot), then try again.',
      );
    const domains = domainsOf(environment);
    const email = request.email === undefined ? null : checked('email', request.email, EMAIL);
    const certbot = command(
      'issue',
      'certbot',
      'certonly',
      '--webroot',
      '-w',
      ACME_ROOT,
      '--cert-name',
      names.name,
      ...domains.flatMap((domain) => ['-d', domain]),
      '--non-interactive',
      '--agree-tos',
      // The email is in certbot's argv while it runs (Q6 accepts that); EFF's newsletter is never asked for.
      ...(email === null ? ['--register-unsafely-without-email'] : ['--email', email, '--no-eff-email']),
    );
    const operations = siteApply(input, { tls: true, before: [certbot], files: [hookFile] });
    // certbot proves each domain through the site as it is now: it must be this environment's, serving them all.
    const served = servedBy(environment, input.live);
    const apply = 'Apply the site first: Let’s Encrypt checks each domain through it.';
    if (served === null) throw noSite(environment, `has no site on ${server.name} yet`, apply);
    const missing = domains.findIndex((domain) => !served.has(domain));
    if (missing !== -1)
      throw noSite(environment, `’s site on ${server.name} doesn’t serve site.domains.${missing} yet`, apply);
    const warnings: ServerChangeWarning[] = [
      ...(notHere(domains, input.dns) ? (['dnsNotHere'] as const) : []),
      'acmeNeedsPort80',
    ];
    return { riskClass: 'write', operations, warnings, serverReaches: [ACME_ENDPOINT] };
  },
};
