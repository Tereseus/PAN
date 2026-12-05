package dev.pan.app.vpn

/** The China edition: no WireGuard or Tailscale in it; the HTTPS link is the only way to the hub. */
object Edition {
    const val NAME = "china"
    val tunnels: Tunnels = NoTunnels
}
