# server-lab (deploy Phase 2 plan PR 17, deploy applet design §5): an Ubuntu 24.04 server for the Server page's change
# sets, set up as the areas expect one. nginx, PHP 8.3-FPM, Supervisor and cron run under supervisord, which is the
# container's init (supervisord.conf), and a systemctl shim maps systemd's verbs onto it (systemctl). It also has git,
# curl and Composer, so it is a deploy target too: the several-Servers tests deploy to php-app and server-lab together.
# ufw can't change a container's firewall, and Let's Encrypt can't reach it, so the firewall and TLS issuance stay
# manual checks (e2e/manual-checks.yaml); certbot is installed so the TLS area's plan and its certificate list run.
# The base image is pinned by digest (plan §4.1); the SSH user gets passwordless sudo, for that user only.
# The monitor applet's reads (monitor applet design §6) add a Laravel-shaped app behind its own nginx site, a script
# that writes a known exception to its log, the read-only login suite-ro, and a local apt repository with one pending
# security update (monitor-setup.sh, apt-test-repo.sh). apt-utils is for that repository's index (apt-ftparchive).
FROM ubuntu:24.04@sha256:68ee22004a9109b44973313b02ff7b1de250f1de0f5ecb628d73f579aaff33ac
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    openssh-server sudo supervisor cron procps ca-certificates git curl unzip apt-utils \
    nginx certbot \
    php8.3-fpm php8.3-cli php8.3-mbstring php8.3-xml php8.3-curl php8.3-zip php8.3-sqlite3 php8.3-bcmath \
    php8.3-intl \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /run/sshd /run/php /etc/ssh/authorized_keys /etc/ssh/hostkeys /srv/deploy /srv/git \
  && rm -f /etc/ssh/ssh_host_*
COPY --from=composer:2 /usr/bin/composer /usr/bin/composer
COPY supervisord.conf /etc/supervisor/supervisord.conf
COPY systemctl /usr/local/bin/systemctl
COPY entrypoint.sh /usr/local/sbin/server-lab-entrypoint
RUN chmod 0755 /usr/local/bin/systemctl /usr/local/sbin/server-lab-entrypoint
# The monitor applet's additions. The apt repository comes last: its script ends with the only `apt-get update` after
# the lists above were removed, and it reads the local source alone, so the image keeps lists for that source only.
COPY monitor-setup.sh apt-test-repo.sh monitor.test.conf suite-monitor-exception /tmp/server-lab/
COPY monitor-app /tmp/server-lab/monitor-app
RUN bash /tmp/server-lab/monitor-setup.sh \
  && bash /tmp/server-lab/apt-test-repo.sh \
  && rm -rf /tmp/server-lab
EXPOSE 22 80 8080
ENTRYPOINT ["/bin/sh", "/usr/local/sbin/server-lab-entrypoint"]
