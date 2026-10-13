# PHP app server for the code runner's tests (run-code spec §7): PHP 8.3, sshd and the fixture Laravel app.
# The build context is the fixture app (packages/core/test/code/fixtures/laravel). entrypoint.sh and sshd_config are
# mounted at run time from test/env/php-app (docker-compose.yml), because they sit outside that context.
FROM php:8.3-cli-bookworm
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssh-server procps unzip \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /run/sshd /etc/ssh/authorized_keys /etc/ssh/hostkeys \
  && rm -f /etc/ssh/ssh_host_*
COPY --from=composer:2 /usr/bin/composer /usr/bin/composer
COPY . /var/www/app
WORKDIR /var/www/app
# A checkout may hold a local vendor/, SQLite files, caches and logs; start from the committed files only.
ENV COMPOSER_ALLOW_SUPERUSER=1
RUN rm -rf vendor database/*.sqlite database/*.sqlite-journal bootstrap/cache/*.php storage/logs/*.log \
  && composer install --no-dev --no-interaction --no-progress \
  && php artisan migrate:fresh --seed --force \
  && rm -f storage/logs/*.log
EXPOSE 22
ENTRYPOINT ["/bin/sh", "/run/php-app-src/entrypoint.sh"]
