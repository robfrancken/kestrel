# PHP app server for the code runner's tests (run-code spec §7): PHP 8.3, sshd and the fixture Laravel app. pdo_mysql and
# pdo_pgsql let scratchpads reach the test databases (query-lens spec §5.12); /var/www/current is a symlink to the app,
# like a deploy behind a `current` link (§3.6).
# The deploy applet's tests (deploy applet design §5) deploy the same app from a bare repository, /srv/git/app.git, into
# /srv/deploy/<test id>: git and curl for the stages, a Composer cache so `composer install` needs no network, and
# PHP's built-in server on 127.0.0.1:8080 (started by entrypoint.sh) for the health check.
# The build context is the fixture app (packages/core/test/code/fixtures/laravel). entrypoint.sh and sshd_config are
# mounted at run time from test/env/php-app (docker-compose.yml), because they sit outside that context.
FROM php:8.3-cli-bookworm
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssh-server procps unzip libpq-dev git curl \
  && docker-php-ext-install pdo_mysql pdo_pgsql \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /run/sshd /etc/ssh/authorized_keys /etc/ssh/hostkeys \
  && rm -f /etc/ssh/ssh_host_*
COPY --from=composer:2 /usr/bin/composer /usr/bin/composer
COPY . /var/www/app
RUN ln -s /var/www/app /var/www/current
WORKDIR /var/www/app
# A checkout may hold a local vendor/, SQLite files, caches and logs; start from the committed files only. The install
# fills the Composer cache that deploys reuse (login shells get COMPOSER_CACHE_DIR from /etc/profile.d).
ENV COMPOSER_ALLOW_SUPERUSER=1 COMPOSER_CACHE_DIR=/srv/composer-cache
RUN rm -rf vendor database/*.sqlite database/*.sqlite-journal bootstrap/cache/*.php storage/logs/*.log \
  && composer install --no-dev --no-interaction --no-progress --prefer-dist \
  && php artisan migrate:fresh --seed --force \
  && rm -f storage/logs/*.log \
  && chmod -R a+rwX /srv/composer-cache \
  && echo 'export COMPOSER_CACHE_DIR=/srv/composer-cache' > /etc/profile.d/composer-cache.sh
# The deploy fixture: the app's committed files plus public/up (the health check's 200), as the first commit on main.
COPY . /srv/deploy-src
RUN cd /srv/deploy-src \
  && rm -rf vendor database/*.sqlite database/*.sqlite-journal bootstrap/cache/*.php storage/logs/*.log \
  && mkdir -p public && echo ok > public/up \
  && printf '/vendor/\n/database/*.sqlite\n' > .gitignore \
  && git init -q -b main \
  && git add -A \
  && git -c user.name=Fixture -c user.email=fixture@example.com commit -qm 'The deploy fixture app' \
  && git clone -q --bare /srv/deploy-src /srv/git/app.git \
  && rm -rf /srv/deploy-src \
  && mkdir -p /srv/deploy
EXPOSE 22
ENTRYPOINT ["/bin/sh", "/run/php-app-src/entrypoint.sh"]
