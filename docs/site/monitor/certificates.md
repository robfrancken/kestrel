# Certificates

The **Certificates** list on a server's [Security](./security.md) tab shows each certificate nginx serves over TLS:

- the site's name and the other names on the certificate;
- when it expires, for example **Expires in 10 days**;
- who issued it;
- whether its renewal last worked, for example "certbot renewal ran 9 hours ago" or "certbot renewal failed 2 days ago".

The **Soonest certificate expiry** tile counts down to the first one to expire.

{applet.monitor} reads each certificate on the server, from the file nginx's site names. It never connects to your domains. It reads the expiry, the issuer's name (shown as plain text) and up to 20 names, and never a private key.

For Let's Encrypt's certificates, it also reads Certbot's renewal timer, from the Debian package or the snap: when it last ran and whether that run worked.

## Couldn't read the certificate

Let's Encrypt keeps its certificates in a folder only root can open. So {applet.monitor} reads them through `sudo -n` when the login has passwordless sudo. Without it, the row says **Couldn't read the certificate**. See [Watch a server](./watching.md) for the login it needs.
