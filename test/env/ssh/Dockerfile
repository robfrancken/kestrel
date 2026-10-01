# SSH bastion for the FreeTable test environment (spec 04 §2.2): password, keys, and keyboard-interactive with TOTP.
FROM debian:trixie-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssh-server libpam-google-authenticator netcat-openbsd \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /run/sshd /etc/ssh/authorized_keys /etc/ssh/hostkeys \
  && rm -f /etc/ssh/ssh_host_*
COPY sshd_config /etc/ssh/sshd_config
COPY pam-sshd /etc/pam.d/sshd
COPY entrypoint.sh /usr/local/bin/bastion-entrypoint
RUN chmod 755 /usr/local/bin/bastion-entrypoint
EXPOSE 22
ENTRYPOINT ["/usr/local/bin/bastion-entrypoint"]
