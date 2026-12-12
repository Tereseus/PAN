package dev.pan.app.ui.main

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.pan.app.data.DataRepository
import dev.pan.app.network.PanServerApi
import dev.pan.app.network.PanServerClient
import dev.pan.app.network.dto.DeviceSensorConfig
import dev.pan.app.network.dto.IntuitionSnapshot
import dev.pan.app.network.dto.SensorAttachRequest
import dev.pan.app.network.dto.SensorUpdateRequest
import dev.pan.app.sensor.SensorContext
import dev.pan.app.service.PanForegroundService
import dev.pan.app.stt.GoogleStreamingStt
import dev.pan.app.di.DeviceNameHolder
import dev.pan.app.network.DeviceItem
import dev.pan.app.vpn.RemoteAccessManager
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.launch
import javax.inject.Inject

@HiltViewModel
class MainViewModel @Inject constructor(
    private val serverClient: PanServerClient,
    private val dataRepository: DataRepository,
    private val sttEngine: GoogleStreamingStt,
    private val sensorContext: SensorContext,
    private val api: PanServerApi,
    private val remoteAccessManager: RemoteAccessManager,
    private val application: android.app.Application
) : ViewModel() {

    val isServerConnected: StateFlow<Boolean> = serverClient.isConnected

    // Remote access state from RemoteAccessManager
    val remoteAccessEnabled: StateFlow<Boolean> = remoteAccessManager.enabled
    val remoteAccessStatus: StateFlow<String> = remoteAccessManager.status
    val remoteAccessIp: StateFlow<String> = remoteAccessManager.ip
    val remoteAccessOrg: StateFlow<String> = remoteAccessManager.org

    /**
     * "PAN Link, over your home network" (or through Tailscale) while the app reaches PAN
     * through PAN Link, else null. Asks the link, so call it off the main thread.
     */
    /** This device has been paired with a computer (ΠAN Link holds its key). Asks the link: off the main thread. */
    fun linkPaired(): Boolean = remoteAccessManager.link.isPaired()

    fun linkLine(): String? {
        val link = remoteAccessManager.link
        if (link.baseUrlIfConnected() == null) return null
        return "ΠAN Link" + (link.pathWords()?.let { ", $it" } ?: "")
    }
    val lastAction: StateFlow<String> = PanForegroundService.lastAction
    val sttStatus: StateFlow<String> = PanForegroundService.sttStatus

    // PAN deliberation surfaces — drive the PanThinkingCard in MainScreen.
    val isThinking: StateFlow<Boolean> = PanForegroundService.isThinking
    val currentFiller: StateFlow<String> = PanForegroundService.currentFiller
    val lastQueryText: StateFlow<String> = PanForegroundService.lastQueryText
    val lastResponseText: StateFlow<String> = PanForegroundService.lastResponseText
    val lastResponseMs: StateFlow<Long> = PanForegroundService.lastResponseMs
    val lastFirstChunkMs: StateFlow<Long> = PanForegroundService.lastFirstChunkMs

    val isMicEnabled: StateFlow<Boolean> = PanForegroundService.micEnabled

    private val _deviceTarget = MutableStateFlow("auto")
    val deviceTarget: StateFlow<String> = _deviceTarget

    private val _deviceName = MutableStateFlow(android.os.Build.MODEL)
    val deviceName: StateFlow<String> = _deviceName

    // Tier 0: identity for the top bar — display nickname + active org name.
    // Defaults to "Personal" so the bar renders something sane before the
    // /me request returns.
    private val _displayNickname = MutableStateFlow("")
    val displayNickname: StateFlow<String> = _displayNickname
    private val _activeOrgName = MutableStateFlow("Personal")
    val activeOrgName: StateFlow<String> = _activeOrgName
    private val _activeOrgSlug = MutableStateFlow("personal")
    val activeOrgSlug: StateFlow<String> = _activeOrgSlug

    private val _devices = MutableStateFlow<List<DeviceItem>>(emptyList())
    val devices: StateFlow<List<DeviceItem>> = _devices

    private val _sensors = MutableStateFlow<List<DeviceSensorConfig>>(emptyList())
    val sensors: StateFlow<List<DeviceSensorConfig>> = _sensors

    // Intuition — live situational awareness from the server
    private val _intuition = MutableStateFlow<IntuitionSnapshot?>(null)
    val intuition: StateFlow<IntuitionSnapshot?> = _intuition

    private val _sensorsLoading = MutableStateFlow(false)
    val sensorsLoading: StateFlow<Boolean> = _sensorsLoading

    // Track which device the sensor UI is showing, so background poll knows what to fetch
    private var activeSensorDeviceId: Int? = null

    val pendingCount: StateFlow<Int> = dataRepository.pendingCount()
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(), 0)

    // ---- Home (0.5.1) ----
    /** The talk: what PAN heard and what it answered, newest first. Kept on the phone. */
    val talk: StateFlow<List<dev.pan.app.data.entity.ConversationEntity>> = dataRepository.getRecentConversations()
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())

    /** His line while he is still saying it. */
    val liveWords: StateFlow<String> = dev.pan.app.stt.LiveWords.text

    // "Needs you": things waiting for allow or deny, and open alerts.
    private val _approvals = MutableStateFlow<List<dev.pan.app.network.dto.PermissionPrompt>>(emptyList())
    val approvals: StateFlow<List<dev.pan.app.network.dto.PermissionPrompt>> = _approvals
    private val _alerts = MutableStateFlow<List<dev.pan.app.network.dto.AlertItem>>(emptyList())
    val alerts: StateFlow<List<dev.pan.app.network.dto.AlertItem>> = _alerts

    private suspend fun pollNeedsYou() {
        if (!serverClient.ownersDevice()) return   // approvals and alerts are the owner's
        try { api.getPermissions().body()?.permissions?.let { _approvals.value = it } } catch (_: Exception) {}
        try { api.getAlerts().body()?.let { _alerts.value = it } } catch (_: Exception) {}
    }

    fun answerApproval(id: Long, allow: Boolean) {
        _approvals.value = _approvals.value.filter { it.id != id }
        viewModelScope.launch {
            try {
                api.respondPermission(dev.pan.app.network.dto.PermissionRespondRequest(if (allow) "1" else "3", id))
            } catch (_: Exception) {}
        }
    }

    fun dismissAlert(id: Long) {
        _alerts.value = _alerts.value.filter { it.id != id }
        viewModelScope.launch {
            try { api.updateAlert(id, dev.pan.app.network.dto.AlertUpdateRequest("dismissed")) } catch (_: Exception) {}
        }
    }

    // Topic marks on Home (0.5.73): the hub's topic for each recent turn, by turn id (ui/home/TalkTopics.kt).
    private val _topics = MutableStateFlow<Map<String, dev.pan.app.ui.home.TopicMark>>(emptyMap())
    val topics: StateFlow<Map<String, dev.pan.app.ui.home.TopicMark>> = _topics
    @Volatile private var topicsOldHubUntil = 0L

    /**
     * Asks the hub for the topics of the last few hours. An older hub (404) shows no marks and is not
     * asked again for ten minutes; a device paired for another person is not asked (the hub keys the
     * owner's turns by this phone's id, and another person's topics are not this phone's to show).
     */
    suspend fun refreshTopics() {
        val now = System.currentTimeMillis()
        if (now < topicsOldHubUntil) return
        if (!serverClient.ownersDevice()) return
        val device = java.net.URLEncoder.encode(dev.pan.app.ui.home.TalkTopics.deviceId(android.os.Build.MODEL), "UTF-8")
        val since = now - dev.pan.app.ui.home.TalkTopics.WINDOW_MS
        val r = serverClient.hubJson("GET", "/api/v1/voice/topics?device=$device&since=$since") ?: return
        if (r.first == 404) { topicsOldHubUntil = now + 10 * 60_000L; return }
        if (r.first !in 200..299) return
        val got = dev.pan.app.ui.home.TalkTopics.parse(r.second)
        if (got.isNotEmpty()) _topics.value = _topics.value + got
    }

    /** The "Interpreting" badge on Home, tapped. */
    fun stopInterpreting() {
        application.startForegroundService(android.content.Intent(application, PanForegroundService::class.java).apply {
            action = PanForegroundService.ACTION_STOP_INTERPRETING
        })
    }

    /** A line typed, or fixed by hand, in the box on Home. Goes the same way as a spoken one. */
    fun sendTyped(text: String) {
        val line = text.trim()
        if (line.isEmpty()) return
        val intent = android.content.Intent(application, PanForegroundService::class.java).apply {
            action = PanForegroundService.ACTION_TYPED_LINE
            putExtra("text", line)
        }
        application.startForegroundService(intent)
    }

    /**
     * Allow for a risky act (board 1339, the owner Dec 9): his fingerprint, then this phone signs the
     * approval for exactly the question waiting (proof_hash) and the hub checks it, then his yes goes as
     * usual. No fingerprint match or a refused proof: nothing is sent, and he is told why.
     */
    fun allowWithFingerprint(context: android.content.Context, proofHash: String, onProblem: (String) -> Unit) {
        dev.pan.app.ui.memory.Fingerprint.ask(context, "Allow this", "Your fingerprint confirms it") { ok ->
            if (!ok) { onProblem("Not allowed: no fingerprint match."); return@ask }
            viewModelScope.launch {
                val device = android.os.Build.MODEL.lowercase().replace(" ", "-")
                val at = System.currentTimeMillis()
                val sig = dev.pan.app.security.DeviceProof.signApproval(device, proofHash, at)
                if (sig == null) { onProblem("This phone has no signing key yet, so it can't prove it was you."); return@launch }
                val r = serverClient.hubJson("POST", "/api/v1/device-proof/approve",
                    org.json.JSONObject().put("q_hash", proofHash).put("at", at).put("sig", sig))
                if (r != null && r.first == 200) sendTyped("Yes, go ahead.")
                else onProblem("Your hub did not accept it: ${r?.second?.optString("error") ?: "no answer"}.")
            }
        }
    }

    // Track connection state for reconnection logic
    private var wasConnected = false

    init {
        // Don't reset micEnabled on init — it persists across navigation

        // Tailscale auto-connect is triggered by LaunchedEffect in MainScreen
        // (needs Activity context for VPN consent dialog)

        viewModelScope.launch {
            dataRepository.getSetting("device_target")?.let { _deviceTarget.value = it }
            dataRepository.getSetting("device_name")?.let {
                _deviceName.value = it
                DeviceNameHolder.name = it
            }
        }

        // Tier 0: fetch identity for the top bar. Polls periodically so org
        // switching on the server is reflected without an app restart.
        viewModelScope.launch {
            while (true) {
                try {
                    val res = api.getMe()
                    if (res.isSuccessful) {
                        val me = res.body()
                        if (me != null) {
                            _displayNickname.value = me.display_nickname ?: me.display_name
                            me.org?.let { o ->
                                _activeOrgName.value = o.name
                                _activeOrgSlug.value = o.slug
                            }
                        }
                    }
                } catch (_: Exception) {}
                delay(60000) // refresh every 60s
            }
        }

        viewModelScope.launch {
            while (true) {
                serverClient.checkHealth()
                val nowConnected = serverClient.isConnected.value
                // Reconnection: when transitioning false -> true, reload everything
                if (nowConnected && !wasConnected) {
                    refreshDevices()
                    val devId = activeSensorDeviceId
                    if (devId != null) loadSensorsForDevice(devId)
                } else {
                    refreshDevices()
                }
                wasConnected = nowConnected
                delay(10000)
            }
        }

        // Poll sensor state from server every 10s so dashboard changes sync to phone
        viewModelScope.launch {
            delay(5000) // offset from health poll
            while (true) {
                pollSensorState()
                delay(10000)
            }
        }

        // "Needs you" on Home: approvals and alerts, every 5 s.
        viewModelScope.launch {
            delay(3000)
            while (true) {
                pollNeedsYou()
                delay(5000)
            }
        }

        // Poll intuition snapshot every 10s
        viewModelScope.launch {
            delay(2000) // let server connect first
            while (true) {
                pollIntuition()
                delay(10000)
            }
        }
    }

    fun toggleMic() {
        // Mute is a bulk-sensor toggle: muting snapshots all currently-enabled
        // sensors and disables them; unmuting restores from the snapshot.
        // The snapshot is stored per phone device in SharedPreferences so each
        // phone remembers its own previous state independently.
        // 2026-11-11: muting the mic no longer switches every sensor off. It turned GPS off
        // with it, and the sensors came back only when he unmuted from this same button, so
        // after a mute from anywhere else they stayed off for days (the hub had all six off,
        // and PAN told him "your GPS is off"). Mute is the mic only. A snapshot left from the
        // old behaviour is put back once, in loadSensorsForDevice.

        // Existing behavior: tell the foreground service to flip the mic.
        // Send TOGGLE_MIC intent — it handles STT start/stop, notification
        // update, and callback setup.
        val intent = android.content.Intent(application, PanForegroundService::class.java).apply {
            action = "TOGGLE_MIC"
        }
        application.startService(intent)
    }

    /**
     * Snapshot all currently-enabled sensors for this device into SharedPreferences,
     * then disable them all on the server. Per-device key so each phone has its
     * own snapshot.
     */
    private fun snapshotAndDisableAllSensors() {
        val deviceId = activeSensorDeviceId ?: return
        val currentSensors = _sensors.value
        if (currentSensors.isEmpty()) return

        // TODO(tier0-phase7): once geofencing/zones land, skip sensors where
        // forced_by_org = 1 — orgs may require certain sensors (e.g. GPS in
        // an airport sterile zone) to stay on regardless of user mute. The
        // sensor_toggles.forced_by_org column already exists in the schema
        // but is unused until Phase 7 wires zones + polygon-in-point + UI.
        // When that lands: filter currentSensors to non-forced before snapshot,
        // and don't try to re-enable forced sensors on restore (they were never off).
        val snapshot = currentSensors.associate { it.id to it.enabled }
        val json = org.json.JSONObject(snapshot as Map<*, *>).toString()
        val prefs = application.getSharedPreferences("pan_sensor_cache", android.content.Context.MODE_PRIVATE)
        prefs.edit().putString("snapshot_$deviceId", json).apply()

        viewModelScope.launch {
            for (sensor in currentSensors) {
                if (sensor.enabled) {
                    try {
                        api.updateSensor(deviceId, sensor.id, SensorUpdateRequest(enabled = false))
                        sensorContext.setSensorEnabled(sensor.id, false)
                    } catch (_: Exception) {}
                }
            }
            _sensors.value = _sensors.value.map { it.copy(enabled = false) }
        }
    }

    /**
     * Restore the previously-snapshotted sensor states for this device.
     * If no snapshot exists (e.g. first launch, or app was killed while muted
     * after we cleared the snapshot), this is a no-op.
     */
    private fun restoreSensorSnapshot() {
        val deviceId = activeSensorDeviceId ?: return
        val prefs = application.getSharedPreferences("pan_sensor_cache", android.content.Context.MODE_PRIVATE)
        val json = prefs.getString("snapshot_$deviceId", null) ?: return

        val snapshot: Map<String, Boolean> = try {
            val obj = org.json.JSONObject(json)
            buildMap {
                val it = obj.keys()
                while (it.hasNext()) {
                    val k = it.next()
                    put(k, obj.getBoolean(k))
                }
            }
        } catch (_: Exception) { return }

        viewModelScope.launch {
            for ((sensorId, enabled) in snapshot) {
                if (enabled) {
                    try {
                        api.updateSensor(deviceId, sensorId, SensorUpdateRequest(enabled = true))
                        sensorContext.setSensorEnabled(sensorId, true)
                    } catch (_: Exception) {}
                }
            }
            _sensors.value = _sensors.value.map { s ->
                s.copy(enabled = snapshot[s.id] ?: s.enabled)
            }
        }

        // Clear the snapshot — we've consumed it.
        prefs.edit().remove("snapshot_$deviceId").apply()
    }

    fun setDeviceTarget(target: String) {
        _deviceTarget.value = target
        viewModelScope.launch { dataRepository.setSetting("device_target", target) }
    }

    private suspend fun refreshDevices() {
        if (!serverClient.ownersDevice()) return
        try {
            val res = api.deviceList()
            if (res.isSuccessful) {
                val devices = res.body() ?: emptyList()
                _devices.value = devices
                // Auto-detect this phone's device ID for sensor polling
                if (activeSensorDeviceId == null) {
                    val phone = devices.find { it.device_type == "phone" }
                    if (phone != null) {
                        activeSensorDeviceId = phone.id
                    }
                }
            }
        } catch (_: Exception) {}
    }

    fun loadSensorsForDevice(deviceId: Int) {
        activeSensorDeviceId = deviceId
        viewModelScope.launch {
            _sensorsLoading.value = true
            try {
                val res = api.getDeviceSensors(deviceId)
                if (res.isSuccessful) {
                    val sensors = res.body()?.sensors ?: emptyList()
                    _sensors.value = sensors
                    // Sync actual hardware state with server state
                    syncHardwareToServerState(sensors)
                    // Heal: sensors the old bulk mute switched off come back once.
                    restoreSensorSnapshot()
                }
            } catch (_: Exception) {}
            _sensorsLoading.value = false
        }
    }

    /** Background poll: fetch sensor state from server and apply to hardware */
    private suspend fun pollSensorState() {
        val deviceId = activeSensorDeviceId ?: return
        try {
            val res = api.getDeviceSensors(deviceId)
            if (res.isSuccessful) {
                val sensors = res.body()?.sensors ?: emptyList()
                // Only sync if state actually changed (avoid re-triggering STT etc.)
                val oldStates = _sensors.value.associate { it.id to it.enabled }
                val newStates = sensors.associate { it.id to it.enabled }
                if (oldStates != newStates) {
                    _sensors.value = sensors
                    syncHardwareToServerState(sensors)
                }
            }
        } catch (_: Exception) {}
    }

    /** Apply server sensor states to SensorContext (permissions, not hardware control).
     *  NEVER affects Quick Mute — that's a local phone-only control. */
    private fun syncHardwareToServerState(sensors: List<DeviceSensorConfig>) {
        for (s in sensors) {
            // Microphone sensor toggle = PAN permission, NOT Quick Mute
            // Quick Mute is controlled ONLY by the user tapping the toggle on the phone
            sensorContext.setSensorEnabled(s.id, s.enabled)
        }
    }

    // This phone's own Microphone row is the LIVE switch, not a separate permission: it could
    // sit off while PAN listened, because only LIVE starts and stops the mic (2026-11-03).
    private val ownHost = android.os.Build.MODEL.lowercase().replace(" ", "-")
    fun isThisDevice(deviceId: Int): Boolean =
        _devices.value.any { it.id == deviceId && it.hostname.endsWith(ownHost) }

    fun isOwnMic(deviceId: Int, sensorId: String): Boolean =
        sensorId == "microphone" && _devices.value.any { it.id == deviceId && it.hostname.endsWith(ownHost) }

    fun toggleSensorEnabled(deviceId: Int, sensorId: String, enabled: Boolean) {
        // Sensor toggles control what PAN is ALLOWED to use (permissions)
        // They do NOT control Quick Mute — that's phone-only
        sensorContext.setSensorEnabled(sensorId, enabled)

        // Update local UI state immediately (no flicker)
        _sensors.value = _sensors.value.map { s ->
            if (s.id == sensorId) s.copy(enabled = enabled) else s
        }

        // Persist to server DB — do NOT call loadSensorsForDevice here
        // because syncHardwareToServerState would re-trigger sttEngine.enabled
        // while the recognizer is still starting, causing a double-start race condition
        viewModelScope.launch {
            try {
                api.updateSensor(deviceId, sensorId, SensorUpdateRequest(enabled = enabled))
            } catch (_: Exception) {}
        }
    }

    fun toggleSensorAttachment(deviceId: Int, sensorId: String, attachTo: String, enabled: Boolean) {
        viewModelScope.launch {
            try {
                api.updateSensorAttachment(deviceId, sensorId, attachTo, SensorAttachRequest(enabled = enabled))
                // Update locally without full reload for snappy feel
                _sensors.value = _sensors.value.map { s ->
                    if (s.id == sensorId) s.copy(attachments = s.attachments + (attachTo to enabled))
                    else s
                }
            } catch (_: Exception) {}
        }
    }

    fun connectTailscale() {
        viewModelScope.launch {
            // If already connected with working proxy that can reach server, skip
            if (dev.pan.app.vpn.PanVpn.isRunning() && remoteAccessManager.proxyPort.value > 0) {
                // Verify proxy actually works by checking if API calls succeed
                remoteAccessManager.refreshFromVpn()
                if (remoteAccessManager.status.value == "Connected") {
                    android.util.Log.d("PAN-VPN", "Already connected, proxy=${remoteAccessManager.proxyPort.value}")
                    return@launch
                }
                // Proxy exists but not working — stop and restart
                android.util.Log.d("PAN-VPN", "Proxy exists but not connected, restarting...")
                try { dev.pan.app.vpn.PanVpn.disconnect(application) } catch (_: Exception) {}
                kotlinx.coroutines.delay(1000)
            }
            // Delay to let audio/foreground service initialize first
            kotlinx.coroutines.delay(3000)
            remoteAccessManager.setEnabled(true)
            remoteAccessManager.setStatus("Connecting...")
            try {
                // Try auto-auth from server first, only when Tailscale is not connected already:
                // each call mints a key on the owner's tailnet (Nov 15, the Pad asked after joining).
                val alreadyIn = runCatching { dev.pan.app.vpn.PanVpn.isRunning() && dev.pan.app.vpn.PanVpn.getStatus().connected }.getOrDefault(false)
                if (!alreadyIn) try {
                    val deviceName = android.os.Build.MODEL
                    val resp = api.getTailscaleAuthKey(mapOf("device_name" to deviceName, "device_id" to deviceName.lowercase().replace(" ", "-")))
                    if (resp.isSuccessful) {
                        val key = resp.body()?.get("auth_key")?.toString()
                        if (!key.isNullOrBlank() && key != "null") {
                            dev.pan.app.vpn.PanVpn.setAuthKey(application, key)
                        }
                    }
                } catch (_: Exception) {}

                val loginUrl = dev.pan.app.vpn.PanVpn.connect(application)
                if (loginUrl == null && !dev.pan.app.vpn.PanVpn.isRunning()) {
                    // Not started on this device (TailscaleRule): nothing to wait for, and the
                    // status does not sit on "Connecting..." for ever.
                    remoteAccessManager.setStatus("Off")
                } else if (loginUrl != null) {
                    // Never a browser on its own (the owner, Nov 15: people must never see Tailscale).
                    // PAN Link carries the app; Settings > Advanced has the sign-in for a developer.
                    android.util.Log.i("PAN-VPN", "Tailscale wants a sign-in and the hub gave no key: PAN Link only")
                } else {
                    for (i in 0 until 15) {
                        remoteAccessManager.refreshFromVpn()
                        val port = try { dev.pan.app.vpn.Edition.tunnels.tailscaleProxyPort() } catch (_: Exception) { 0 }
                        android.util.Log.d("PAN-VPN", "Poll $i: status=${remoteAccessManager.status.value} proxy=$port")
                        if (remoteAccessManager.status.value == "Connected" && port > 0) break
                        kotlinx.coroutines.delay(1000)
                    }
                    remoteAccessManager.refreshFromVpn()
                    val finalPort = try { dev.pan.app.vpn.Edition.tunnels.tailscaleProxyPort() } catch (_: Exception) { 0 }
                    android.util.Log.d("PAN-VPN", "Final: status=${remoteAccessManager.status.value} proxy=$finalPort shouldUse=${remoteAccessManager.shouldUseTailscale}")
                }
            } catch (e: Exception) {
                android.util.Log.e("PAN-VPN", "connectTailscale failed: ${e.message}")
                remoteAccessManager.setStatus("Failed: ${e.message}")
            }
        }
    }

    private suspend fun pollIntuition() {
        if (!serverClient.ownersDevice()) return
        try {
            val res = api.getIntuitionCurrent()
            if (res.isSuccessful) {
                _intuition.value = res.body()?.snapshot
            }
        } catch (_: Exception) {}
    }

    fun toggleRemoteAccess(context: android.content.Context, enabled: Boolean) {
        viewModelScope.launch {
            if (enabled) {
                remoteAccessManager.setEnabled(true)
                remoteAccessManager.setStatus("Connecting...")
                try {
                    dev.pan.app.vpn.PanVpn.connect(context, byHand = true)   // no browser; see connectTailscale
                    remoteAccessManager.refreshFromVpn()
                } catch (e: Exception) {
                    remoteAccessManager.setStatus("Failed: ${e.message}")
                }
            } else {
                dev.pan.app.vpn.PanVpn.disconnect(context)
                remoteAccessManager.setEnabled(false)
            }
        }
    }
}
