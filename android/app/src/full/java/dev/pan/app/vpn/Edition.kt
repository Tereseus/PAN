package dev.pan.app.vpn

/** The full edition: WireGuard and the app's own Tailscale (panvpn.aar), and the HTTPS link beside them. */
object Edition {
    const val NAME = "full"
    val tunnels: Tunnels = PanvpnTunnels
}
