package dev.pan.app.vpn

import android.content.Context

/**
 * What only the full edition has: WireGuard (pan-link) and the app's own Tailscale, both in
 * panvpn.aar, with the service that runs Tailscale (PanVpnService). The China edition is built
 * without any of it (android/app/build.gradle.kts, -Pedition=china): there [Edition.tunnels] is
 * [NoTunnels] and the HTTPS link is the only way to the hub. Everything else in the app reaches
 * these only through here, so the China edition compiles with no WireGuard class in it.
 */
interface Tunnels {
    /** False in the China edition: no WireGuard, no Tailscale. */
    val present: Boolean

    // pan-link over WireGuard (linkmode in android/pan-vpn)
    fun linkPaired(dataDir: String): Boolean
    fun linkStart(dataDir: String): Int
    fun linkPair(dataDir: String, code: String, name: String): String
    fun linkStatus(dataDir: String): String
    fun linkForget(dataDir: String)
    fun linkNetworkChanged()
    fun linkStop()

    // The app's own Tailscale (tsnet)
    fun tailscaleRunning(): Boolean
    fun tailscaleStatus(): PanVpn.VpnStatus
    fun tailscaleProxyPort(): Int
    fun tailscaleHealth(hubTailnetIp: String): String
    fun restartTailscale()
    fun dialHTTP(host: String, port: Int, path: String): String
    fun findServerIP(peerHostname: String): String

    // The service that runs Tailscale
    fun startService(context: Context, connect: Boolean)
    fun serviceRunning(): Boolean
    fun serviceLoginUrl(): String?
    fun serviceReconnect()
}

/** The China edition's: nothing there. */
object NoTunnels : Tunnels {
    private const val NONE = "this edition has no WireGuard or Tailscale"
    override val present = false
    override fun linkPaired(dataDir: String) = false
    override fun linkStart(dataDir: String): Int = throw UnsupportedOperationException(NONE)
    override fun linkPair(dataDir: String, code: String, name: String): String = throw UnsupportedOperationException(NONE)
    override fun linkStatus(dataDir: String) = "{}"
    override fun linkForget(dataDir: String) {}
    override fun linkNetworkChanged() {}
    override fun linkStop() {}
    override fun tailscaleRunning() = false
    override fun tailscaleStatus() = PanVpn.VpnStatus(connected = false)
    override fun tailscaleProxyPort() = 0
    override fun tailscaleHealth(hubTailnetIp: String) = "{}"
    override fun restartTailscale() {}
    override fun dialHTTP(host: String, port: Int, path: String): String = throw UnsupportedOperationException(NONE)
    override fun findServerIP(peerHostname: String) = ""
    override fun startService(context: Context, connect: Boolean) {}
    override fun serviceRunning() = false
    override fun serviceLoginUrl(): String? = null
    override fun serviceReconnect() {}
}
