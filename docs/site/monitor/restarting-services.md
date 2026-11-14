# Restarting services

After an update replaces a library, the services that loaded the old one keep using it until they restart. The **Updates** tab lists them under **Services running old libraries**, from the server's needrestart, and **Restart…** restarts them.

## Which services

Only the services needrestart lists, and only those running now. The plan shows a `systemctl restart` for each.

Restarting services is a **Run code** action on the [safety ladder](../guide/safety.md), so it asks for a confirmation on staging and production. It runs as a job of {applet.deploy}'s, and the list is read again when it ends.

## Never restarted from here

Some services are never restarted by {applet.monitor}, even when listed:

- **SSH**, which would end the connection the restart runs over;
- **D-Bus**, **systemd's own services**, and the **login terminals** and **user sessions**, which the rest of the system relies on;
- **networking**, which could cut the server off.

Reboot the server to load their new libraries (see [Rebooting](./rebooting.md)), or restart them on the server yourself.

If needrestart isn't installed, or is an old version {applet.monitor} won't run as root, the list stays empty and the **Updates** tab says why.
