import net from 'node:net';

// Where a LAN share may listen (sites Phase 3 plan §3.4): one private IPv4 address the user picked, never 0.0.0.0, a
// public address or IPv6. The same rule as @suite/contracts' PrivateIpv4Schema; egress keeps its own copy because the
// router's worker imports no @suite package (a test keeps the two in step). Node built-ins only.

const PRIVATE = new net.BlockList();
PRIVATE.addSubnet('10.0.0.0', 8, 'ipv4');
PRIVATE.addSubnet('172.16.0.0', 12, 'ipv4');
PRIVATE.addSubnet('192.168.0.0', 16, 'ipv4');

/** A private IPv4 address (10/8, 172.16/12, 192.168/16), written as plain dotted decimal. */
export function isPrivateAddress(address: string): boolean {
  return net.isIPv4(address) && PRIVATE.check(address, 'ipv4');
}
