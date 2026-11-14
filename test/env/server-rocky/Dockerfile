# server-rocky (monitor applet design §6, D13): a small Rocky Linux 9 server for the monitor applet's dnf reads. sshd
# takes keys only (sshd_config), and the SSH user has passwordless sudo, for that user only (entrypoint.sh). dnf has a
# local repository, file:///srv/dnf-test, that offers suite-dummy 1.1 as a security update (updateinfo.xml) over the
# installed 1.0; once the packages are in, Rocky's own repositories are switched off and dnf's cache holds the local
# one alone, so `dnf -C` reads it with no network (dnf-test-repo.sh). nginx and PHP-FPM run beside sshd. systemd isn't
# the container's init: `systemctl list-units` and `is-active` aren't expected to work here (server-lab's shim answers
# `is-active` only).
#
# TODO(maintainer): pin the digest (rockylinux/rockylinux:9@sha256:<digest>) in both FROM lines, as server-lab pins
# Ubuntu's (`docker buildx imagetools inspect rockylinux/rockylinux:9` prints it). This was written with no network
# to look it up.

# The two RPMs and the repository's metadata, built in a stage of their own so the server carries no rpm-build.
FROM rockylinux/rockylinux:9 AS repo
COPY suite-dummy.spec updateinfo.xml /build/
RUN dnf -y install --setopt=install_weak_deps=False rpm-build createrepo_c \
  && mkdir -p /build/rpmbuild/BUILD /build/rpmbuild/BUILDROOT /build/rpmbuild/RPMS /build/rpmbuild/SOURCES \
    /build/rpmbuild/SPECS /build/rpmbuild/SRPMS /srv/dnf-test /srv/installed \
  && for version in 1.0 1.1; do \
    rpmbuild -bb --define '_topdir /build/rpmbuild' --define "suite_version $version" /build/suite-dummy.spec; \
  done \
  && cp /build/rpmbuild/RPMS/noarch/suite-dummy-1.0-1.noarch.rpm /srv/installed/ \
  && cp /build/rpmbuild/RPMS/noarch/suite-dummy-1.1-1.noarch.rpm /srv/dnf-test/ \
  && createrepo_c /srv/dnf-test \
  && modifyrepo_c --mdtype=updateinfo /build/updateinfo.xml /srv/dnf-test/repodata

FROM rockylinux/rockylinux:9
COPY --from=repo /srv/dnf-test /srv/dnf-test
COPY --from=repo /srv/installed/suite-dummy-1.0-1.noarch.rpm /tmp/
COPY suite-test.repo /etc/yum.repos.d/suite-test.repo
# What the monitor's reads run, beside sshd, sudo, nginx and PHP-FPM: procps-ng (ps, pgrep), gawk, util-linux (renice,
# ionice, runuser) and dnf-plugins-core (`dnf needs-restarting`, which takes the container's start as its boot, so it
# finds no reboot needed). PHP-FPM's socket gets plain owner and mode in place of its ACL, which a container's file
# system may refuse.
RUN dnf -y install --setopt=install_weak_deps=False \
    openssh-server sudo shadow-utils procps-ng gawk util-linux dnf-plugins-core nginx php-fpm \
    /tmp/suite-dummy-1.0-1.noarch.rpm \
  && rm -f /tmp/suite-dummy-1.0-1.noarch.rpm \
  && dnf clean all \
  && sed -i \
    -e 's/^listen\.acl_users/;listen.acl_users/' \
    -e 's/^;listen\.owner = .*/listen.owner = nginx/' \
    -e 's/^;listen\.group = .*/listen.group = nginx/' \
    -e 's/^;listen\.mode = .*/listen.mode = 0660/' \
    /etc/php-fpm.d/www.conf \
  && mkdir -p /etc/ssh/authorized_keys /etc/ssh/hostkeys /run/php-fpm \
  && rm -f /etc/ssh/ssh_host_*
# Last: it switches Rocky's repositories off, so no dnf step after it could reach them.
COPY dnf-test-repo.sh /tmp/dnf-test-repo.sh
RUN bash /tmp/dnf-test-repo.sh && rm -f /tmp/dnf-test-repo.sh
COPY entrypoint.sh /usr/local/sbin/server-rocky-entrypoint
RUN chmod 0755 /usr/local/sbin/server-rocky-entrypoint
EXPOSE 22 80
ENTRYPOINT ["/bin/sh", "/usr/local/sbin/server-rocky-entrypoint"]
