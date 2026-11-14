# Health

The **Health** tab of a server's page shows how the server is doing, now and over time.

## Now

Four numbers sit at the top, each with the last hour as a small line under it:

- **CPU**, with the number of cores, and steal time when it's over 5% (a busy neighbour on a shared host);
- **Memory**, as used of total. Used is what's not available, so the cache the kernel can free doesn't count;
- **Disk**, the fullest mount, with its free space;
- **Load per core**.

## History

Pick **1 h**, **24 h**, **7 d** or **30 d** to see CPU, memory, load, network and disk activity as charts. When the server has an nginx access log, two more show the requests a minute and the 5xx responses. **Show as table** shows the same values as a table.

A gap in a chart is a time with no checks: {brand} was closed, or the server couldn't be reached. The chart says which, and never draws a line across it. A reboot shows as a mark on the charts.

{applet.monitor} keeps every sample for 48 hours, then averages of 5 minutes for 14 days, of an hour for 90 days, and of a day for 400 days, each with its lowest and highest value.

## Disks and processes

- **Disks** lists each mount with how full it is, its free space and how many of its inodes are used.
- **Top processes** lists the five busiest processes by CPU, with their memory. Only their names: a command line can hold a password.
- Under them, the kernel, the cores, the memory, the virtualization and whether the server's clock is in sync. A clock more than 60 seconds off is shown.
