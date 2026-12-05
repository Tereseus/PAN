package dev.pan.app.vpn

import android.content.Context
import android.content.Intent
import panvpn.Panvpn

/** [Tunnels] from panvpn.aar (gomobile: pan-link's WireGuard and tsnet) and PanVpnService. */
object PanvpnTunnels : Tunnels {
    override val present = true
    override fun linkPaired(dataDir: String) = Panvpn.linkPaired(dataDir)
    override fun linkStart(dataDir: String) = Panvpn.linkStart(dataDir).toInt()
    override fun linkPair(dataDir: String, code: String, name: String): String = Panvpn.linkPair(dataDir, code, name)
    override fun linkStatus(dataDir: String): String = Panvpn.linkStatus(dataDir)
    override fun linkForget(dataDir: String) = Panvpn.linkForget(dataDir)
    override fun linkNetworkChanged() = Panvpn.linkNetworkChanged()
    override fun linkStop() = Panvpn.linkStop()

    override fun tailscaleRunning() = Panvpn.isRunning()
    override fun tailscaleStatus(): PanVpn.VpnStatus {
        val status = Panvpn.getStatus()
        // By reflection so an older panvpn.aar without these fields still runs.
        fun field(getter: String) = try {
            status.javaClass.getMethod(getter).invoke(status) as? String ?: ""
        } catch (_: Throwable) { "" }
        return PanVpn.VpnStatus(
            connected = status.connected,
            hostname = status.hostname,
            ip = status.ip,
            org = field("getOrg"),
            error = status.error,
            state = field("getState"),
            authUrl = field("getAuthURL"),
        )
    }
    override fun tailscaleProxyPort() = Panvpn.getProxyPort().toInt()
    override fun tailscaleHealth(hubTailnetIp: String): String = Panvpn.tailscaleHealth(hubTailnetIp)
    override fun restartTailscale() = Panvpn.restartTailscale()
    override fun dialHTTP(host: String, port: Int, path: String): String = Panvpn.dialHTTP(host, port.toLong(), path)
    override fun findServerIP(peerHostname: String): String = Panvpn.findServerIP(peerHostname)

    override fun startService(context: Context, connect: Boolean) {
        val intent = Intent(context, PanVpnService::class.java)
            .setAction(if (connect) PanVpnService.ACTION_CONNECT else PanVpnService.ACTION_DISCONNECT)
        if (connect) context.startForegroundService(intent) else context.startService(intent)
    }
    override fun serviceRunning() = PanVpnService.instance != null
    override fun serviceLoginUrl(): String? = PanVpnService.instance?.getLoginUrl()
    override fun serviceReconnect() { PanVpnService.instance?.reconnect() }
}
