// Picking the address to show in the QR code.

import * as os from "os";

export function getLocalIP(): string {
  const interfaces = os.networkInterfaces();

  // Skip VPN/virtual adapters — prefer real Ethernet/Wi-Fi
  const skipPatterns = [
    "tailscale", "zt", "zerotier", "tun", "tap", "vpn",
    "vethernet", "docker", "vmware", "virtualbox", "hyper-v",
    "wsl", "loopback",
  ];

  // First pass: find a real adapter (192.168.x.x, 10.x.x.x, 172.16-31.x.x)
  for (const name of Object.keys(interfaces)) {
    const lower = name.toLowerCase();
    if (skipPatterns.some((p) => lower.includes(p))) continue;

    for (const iface of interfaces[name] || []) {
      if (iface.family === "IPv4" && !iface.internal) {
        return iface.address;
      }
    }
  }

  // Fallback: any non-internal IPv4
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] || []) {
      if (iface.family === "IPv4" && !iface.internal) {
        return iface.address;
      }
    }
  }

  return "127.0.0.1";
}
