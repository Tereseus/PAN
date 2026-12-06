package dev.pan.app

import android.Manifest
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.KeyEvent
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.lifecycle.lifecycleScope
import dagger.hilt.android.AndroidEntryPoint
import dev.pan.app.service.PanForegroundService
import dev.pan.app.tts.TtsManager
import dev.pan.app.ui.navigation.PanNavGraph
import dev.pan.app.ui.theme.PanTheme
import dev.pan.app.update.UpdateChecker
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import javax.inject.Inject

@AndroidEntryPoint
class MainActivity : ComponentActivity() {

    @Inject lateinit var tts: TtsManager
    @Inject lateinit var updateChecker: UpdateChecker
    @Inject lateinit var serverClient: dev.pan.app.network.PanServerClient

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { permissions ->
        // Start the service regardless — it'll handle missing permissions gracefully
        startPanService()
        // Then the one more ask, on its own with its reason (board 1262).
        askScreenshotsOnce()
    }

    // His screenshots (service/ScreenshotWatcher.kt): "Select photos" lets ΠAN see none of the new ones.
    private val screenshotLauncher = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        if (dev.pan.app.service.ScreenshotWatcher.allowed(this))
            runCatching { startForegroundService(Intent(this, PanForegroundService::class.java).setAction(dev.pan.app.service.ScreenshotWatcher.ACTION_ALLOWED)) }
        else Toast.makeText(this, "ΠAN won't see your screenshots. To change it: Settings, Apps, ΠAN, Permissions, Photos and videos, Allow all.", Toast.LENGTH_LONG).show()
    }

    /**
     * Asked once, on the owner's own phone: may new screenshots go to his hub (board 1262)? Said in
     * plain words first, then Android's own ask. Not asked again either way; Android's settings change it.
     */
    private fun askScreenshotsOnce() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        if (dev.pan.app.service.ScreenshotWatcher.allowed(this)) return
        val prefs = getSharedPreferences(ASKS_PREFS, MODE_PRIVATE)
        if (prefs.getBoolean(ASKED_SCREENSHOTS, false)) return
        lifecycleScope.launch {
            if (!serverClient.ownersDevice() || isFinishing || isDestroyed) return@launch
            prefs.edit().putBoolean(ASKED_SCREENSHOTS, true).apply()
            val perms = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
                arrayOf(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)
            else arrayOf(Manifest.permission.READ_MEDIA_IMAGES)
            android.app.AlertDialog.Builder(this@MainActivity)
                .setTitle("Your screenshots")
                .setMessage("When you take a screenshot, ΠAN can keep it on your hub, so you can ask \"what is that?\" about it. Only new screenshots go, never the ones already on your phone. Android asks next: choose Allow all.")
                .setPositiveButton("Continue") { _, _ -> screenshotLauncher.launch(perms) }
                .setNegativeButton("Not now", null)
                .show()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()

        // Request all permissions upfront
        val permissions = mutableListOf(
            Manifest.permission.RECORD_AUDIO,
            Manifest.permission.ACCESS_FINE_LOCATION,
            Manifest.permission.ACCESS_COARSE_LOCATION,
            Manifest.permission.READ_CALENDAR,
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            permissions.add(Manifest.permission.BLUETOOTH_SCAN)
            permissions.add(Manifest.permission.BLUETOOTH_CONNECT)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            permissions.add(Manifest.permission.POST_NOTIFICATIONS)
        }

        permissionLauncher.launch(permissions.toTypedArray())

        takeOpenPage(intent)
        setContent {
            PanTheme {
                PanNavGraph()
            }
        }

        // Self-update check — non-blocking, runs once per launch (not on rotation),
        // and says what it found so an update never goes unnoticed.
        // Delay 8s so Tailscale has time to come up (UpdateChecker prefers
        // the tailnet base URL and falls back to LAN if it isn't ready).
        if (savedInstanceState == null) {
            lifecycleScope.launch {
                delay(8_000)
                when (val found = updateChecker.check()) {
                    is UpdateChecker.Result.UpdateAvailable -> {
                        // The build is 219 MB since the voice is inside it. By itself it is only
                        // fetched on a network that is not metered, and never during a call: on
                        // 2026-11-19 it came down in the middle of one. Settings fetches it any time.
                        val metered = (getSystemService(CONNECTIVITY_SERVICE) as? android.net.ConnectivityManager)?.isActiveNetworkMetered ?: true
                        if (!dev.pan.app.update.UpdatePolicy.fetchAtLaunch(metered, dev.pan.app.audio.CallAudio.active)) {
                            toast("Update ${found.versionName} is ready. It downloads on Wi-Fi, or now from Settings.")
                            return@launch
                        }
                        toast("Update ${found.versionName} found, downloading…")
                        val done = updateChecker.checkAndInstall(this@MainActivity)
                        if (done is UpdateChecker.Result.Error) toast("Update failed: ${done.message}")
                    }
                    is UpdateChecker.Result.UpToDate -> toast("ΠAN ${BuildConfig.VERSION_NAME} is up to date")
                    // A phone that was never paired has no computer to ask: Home says so, no error here.
                    is UpdateChecker.Result.Error -> if (updateChecker.paired()) toast("Couldn't check for updates: ${found.message}")
                    else -> {}
                }
            }
        }
    }

    // How the start up update check went: Developer options only (owner, Nov 26). A buyer
    // still gets Android's own install ask, and Settings > Updates and about says it all.
    private fun toast(message: String) {
        if (dev.pan.app.ui.settings.DevOptions.on(this)) Toast.makeText(this, message, Toast.LENGTH_LONG).show()
    }

    /**
     * Only the power button silences TTS.
     *
     * This used to catch EVERY key and `return true`, which consumed the event.
     * So reaching for volume-up while PAN was talking both cut it off AND threw
     * the keypress away, meaning the volume never actually changed - you could
     * not turn it up, only mute it by accident.
     *
     * KEYCODE_POWER is normally swallowed by the system and never reaches an
     * app, so the screen-off receiver below is what makes "power stops it"
     * actually work. This branch is kept for the devices that do deliver it.
     */
    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        if (keyCode == KeyEvent.KEYCODE_POWER && tts.isSpeaking) {
            tts.stop()
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    /** Pressing power turns the screen off, which is the signal we can actually see. */
    private val screenOffReceiver = object : android.content.BroadcastReceiver() {
        override fun onReceive(c: android.content.Context?, i: Intent?) {
            if (i?.action == Intent.ACTION_SCREEN_OFF && tts.isSpeaking) tts.stop()
        }
    }

    override fun onStart() {
        super.onStart()
        visible = true
        // The app opened: a fact for Intuition on the hub (board 1262), at most once a minute.
        val now = android.os.SystemClock.elapsedRealtime()
        if (openedSentAt == 0L || now - openedSentAt > 60_000L) {
            openedSentAt = now
            lifecycleScope.launch { if (serverClient.ownersDevice()) serverClient.sendTrigger("app_opened") }
        }
        // ACTION_SCREEN_OFF is not sent to manifest-declared receivers, so it
        // has to be registered at runtime.
        registerReceiver(screenOffReceiver, android.content.IntentFilter(Intent.ACTION_SCREEN_OFF))
    }

    override fun onStop() {
        super.onStop()
        visible = false
        try { unregisterReceiver(screenOffReceiver) } catch (_: IllegalArgumentException) {}
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        takeOpenPage(intent)
    }

    /** A Settings page asked for by whoever opened the app (the load widget opens Diagnostics). */
    private fun takeOpenPage(intent: Intent?) {
        intent?.getStringExtra(EXTRA_OPEN_PAGE)?.takeIf { it.isNotBlank() }?.let {
            openPage.value = it
            intent.removeExtra(EXTRA_OPEN_PAGE)
        }
    }

    companion object {
        private const val ASKS_PREFS = "pan_asks"
        private const val ASKED_SCREENSHOTS = "screenshots_asked"
        @Volatile private var openedSentAt = 0L

        /** Extra naming a Settings page to open, e.g. "diagnostics" (service/LoadWidget.kt). */
        const val EXTRA_OPEN_PAGE = "pan_open_page"
        /** The Settings page waiting to be opened; the nav graph goes to Settings, Settings opens it. */
        val openPage = kotlinx.coroutines.flow.MutableStateFlow<String?>(null)

        /** True while ΠAN's own screen is on view: Android lets the service open another app only then
         *  (or with "Display over other apps"), so navigation knows when it needs a notification instead. */
        @Volatile var visible = false
    }

    private fun startPanService() {
        val intent = Intent(this, PanForegroundService::class.java)
        startForegroundService(intent)
    }
}
