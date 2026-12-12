package dev.pan.app.ui.settings

import dev.pan.app.ui.components.pointedAt
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Build
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.Phone
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.Star
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.foundation.clickable
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import kotlinx.coroutines.launch

/**
 * Settings opens on a short list of pages (0.5.18): it was one long scroll of ten sections.
 * What is on each page is in SettingsScreen below, in an `if (page == "...")` block per page.
 */
private data class SettingsPage(val key: String, val title: String, val about: String, val icon: ImageVector)

// Five pages (board 1238, the owner Dec 5: nine pages were too many and hard to find things in). The models, the machines
// and what is running are one page, ΠAN; this phone's name, connection, voice and accessories are one.
private val SETTINGS_PAGES = listOf(
    SettingsPage("pan", "ΠAN", "Your smart model, the hub's models, your machines and what is running", Icons.Default.Settings),
    SettingsPage("phone", "This phone", "Its name, how it reaches ΠAN, voice and sounds, headphones and glasses", Icons.Default.Phone),
    SettingsPage("privacy", "Privacy", "What goes to your smart model, Incognito, the lock on Memory, what each device may use", Icons.Default.Lock),
    // Mods (ModsPage.kt, board 1299): add-ons he turns on, the Data Dividend first. Owner's devices only.
    SettingsPage("mods", "Mods", "Add-ons you choose to turn on, starting with the Data Dividend", Icons.Default.Star),
    SettingsPage("about", "Updates and help", "How to use ΠAN, new versions, send a report", Icons.Default.Refresh),
    // Only while Developer options are on.
    SettingsPage("developer", "Developer", "Services, the Hub screen, test switches", Icons.Default.Build),
)
// Opened from Updates and help; not a card of its own.
private val GUIDE_PAGE = SettingsPage("guide", "How to use ΠAN", "What ΠAN does and how to use it, with pictures", Icons.Default.Info)
// The old page names (the load widget, older links) and where each went.
private val OLD_PAGES = mapOf("connection" to "phone", "voice" to "phone", "accessories" to "phone", "models" to "pan", "diagnostics" to "pan")


@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(
    onBack: (() -> Unit)? = null,            // null = shown as a tab (0.5.1), so no back arrow
    mainViewModel: dev.pan.app.ui.main.MainViewModel? = null,
    onOpenHub: () -> Unit = {},
    viewModel: SettingsViewModel = hiltViewModel()
) {
    val deviceName by viewModel.deviceName.collectAsState()
    val serverUrl by viewModel.serverUrl.collectAsState()
    val beepEnabled by viewModel.beepEnabled.collectAsState()
    val vibrationEnabled by viewModel.vibrationEnabled.collectAsState()
    val remoteAccessEnabled by viewModel.remoteAccessEnabled.collectAsState()
    val remoteAccessStatus by viewModel.remoteAccessStatus.collectAsState()
    val remoteAccessIp by viewModel.remoteAccessIp.collectAsState()
    val personality by viewModel.personality.collectAsState()
    val incognitoMode by viewModel.incognitoMode.collectAsState()
    val incognitoAllowed by viewModel.incognitoAllowed.collectAsState()
    val toastMessage by viewModel.toastMessage.collectAsState()
    val updateChecking by viewModel.updateChecking.collectAsState()
    val updateProgress by viewModel.updateProgress.collectAsState()
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val snackbarHostState = remember { SnackbarHostState() }
    // Developer options (About, at the bottom): the tools for building ΠAN stay out of a buyer's way.
    // Everything marked developer in docs/UI-INVENTORY.md checks it (DevOptions.kt).
    val developerMode by rememberDeveloperMode()

    // Show toast messages from ViewModel
    LaunchedEffect(toastMessage) {
        toastMessage?.let {
            snackbarHostState.showSnackbar(it)
            viewModel.clearToast()
        }
    }

    // Which page is open: "" is the list of pages. Back goes to the list first.
    var page by rememberSaveable { mutableStateOf("") }
    val scroll = rememberScrollState()
    LaunchedEffect(page) { scroll.scrollTo(0) }
    BackHandler(enabled = page.isNotEmpty()) { page = if (page == "guide") "about" else "" }
    // A page asked for from outside the app (the load widget opens Diagnostics, board 1231).
    val askedPage by dev.pan.app.MainActivity.openPage.collectAsState()
    LaunchedEffect(askedPage) {
        askedPage?.let { want ->
            val to = OLD_PAGES[want] ?: want
            if (SETTINGS_PAGES.any { it.key == to }) page = to
            dev.pan.app.MainActivity.openPage.value = null
        }
    }
    // Show me how (Pointer.kt, board 1365): a spot on a Settings page opens that page first.
    val pointed by dev.pan.app.ui.components.Pointer.target.collectAsState()
    LaunchedEffect(pointed) {
        dev.pan.app.ui.components.Pointer.SPOTS[pointed]?.page?.let { page = it }
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            TopAppBar(
                title = { Text((SETTINGS_PAGES + GUIDE_PAGE).firstOrNull { it.key == page }?.title ?: "Settings") },
                navigationIcon = {
                    if (page.isNotEmpty()) {
                        IconButton(onClick = { page = if (page == "guide") "about" else "" }) {
                            Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back to Settings")
                        }
                    } else if (onBack != null) {
                        IconButton(onClick = onBack) {
                            Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                        }
                    }
                }
            )
        }
    ) { padding ->
        // The guide is a page of its own that scrolls by itself (GuideView), not inside the column.
        if (page == "guide") GuideView(Modifier.padding(padding).fillMaxSize()) { page = "about" } else
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .padding(16.dp)
                .verticalScroll(scroll),
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            // The first screen: one row per group. Each opens its own page, so nothing is a long scroll.
            if (page.isEmpty()) {
                // Settings as cards (SettingsCards.kt, the owner Dec 1): one card per page, each with a live
                // line. What is running and How ΠAN works live in Diagnostics (0.5.83): people rarely change
                // them, and the first screen stays a short, calm list.
                val lines = rememberPageLines(viewModel, deviceName, beepEnabled, vibrationEnabled, incognitoMode)
                // Models is the owner's page: a person's device has no model to pick.
                var ownerList by remember { mutableStateOf(false) }
                LaunchedEffect(Unit) { ownerList = runCatching { viewModel.ownersDevice() }.getOrDefault(false) || dev.pan.app.network.PanServerClient.ownerViewForTest }
                SETTINGS_PAGES.filter { (it.key !in setOf("pan", "mods") || ownerList) && (it.key != "developer" || developerMode) }.forEach { entry ->
                    androidx.compose.foundation.layout.Box(Modifier.pointedAt("settings_${entry.key}")) {
                        SettingsPageCard(entry.title, lines[entry.key] ?: entry.about, entry.icon) { page = entry.key }
                    }
                }
                Text("ΠAN " + dev.pan.app.BuildConfig.VERSION_NAME, style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (page == "phone") {
            // Device
            Text("This device", style = MaterialTheme.typography.titleMedium)

            OutlinedTextField(
                value = deviceName,
                onValueChange = { viewModel.setDeviceName(it) },
                label = { Text("Device Name") },
                modifier = Modifier.fillMaxWidth(),
                singleLine = true
            )
            Text("The name your other devices see",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant)

            HorizontalDivider()

            // Connection: which way this phone reaches PAN right now, said first and plainly.
            Text("How it reaches ΠAN", style = MaterialTheme.typography.titleMedium)

            val link = viewModel.remoteAccessManager.link
            // The way in the app uses now (PAN Link's port while it works, else Tailscale's),
            // and PAN Link's own state, read off the main thread every 2 s.
            var conn by remember { mutableStateOf(ConnectionView()) }
            var confirmForget by remember { mutableStateOf(false) }
            LaunchedEffect(Unit) {
                while (true) {
                    conn = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                        val proxy = viewModel.getRemoteProxyUrl()
                        ConnectionView(
                            loaded = true,
                            proxyUrl = proxy,
                            viaLink = proxy != null && proxy == link.baseUrlIfConnected(),
                            linkSummary = link.summary(),
                            linkPaired = link.isPaired(),
                            linkWay = link.pathWords(),
                        )
                    }
                    kotlinx.coroutines.delay(2_000)
                }
            }
            val proxyUrl = conn.proxyUrl
            val linkPaired = conn.linkPaired
            Text(
                when {
                    !conn.loaded -> "Checking…"
                    conn.viaLink -> "Using ΠAN Link" + (conn.linkWay?.let { ", $it" } ?: "")
                    proxyUrl != null && linkPaired -> "Using the backup route: ΠAN Link isn't reaching your computer"
                    proxyUrl != null -> "Using the backup route"
                    else -> "Not connected to ΠAN yet, connecting…"
                },
                style = MaterialTheme.typography.bodyLarge,
                color = if (proxyUrl != null || !conn.loaded) MaterialTheme.colorScheme.primary
                       else MaterialTheme.colorScheme.error
            )
            if (developerMode) {
                OutlinedTextField(
                    value = proxyUrl ?: serverUrl.ifEmpty { "Not found yet" },
                    onValueChange = { },
                    label = { Text("ΠAN Server") },
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true,
                    readOnly = true
                )
            }

            // The HTTPS link: a switch here, one line in the China edition (LinkModeSwitch.kt, board 1247).
            LinkModeSwitch(link, snackbarHostState)

            // ΠAN Link's own state, Forget and Pair this phone (it needs Tailscale): Developer options only.
            if (developerMode) {
                Text("ΠAN Link", style = MaterialTheme.typography.titleSmall)
                Text(conn.linkSummary,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TextButton(onClick = {
                    context.startActivity(android.content.Intent(context, dev.pan.app.vpn.ScanPairActivity::class.java))
                }) { Text("Scan a pairing code") }
                if (developerMode && linkPaired) {
                    TextButton(onClick = { confirmForget = true }) { Text("Forget this pairing") }
                } else if (developerMode) {
                    // A phone that already reaches PAN (over Tailscale) gets a code from PAN itself.
                    var pairing by remember { mutableStateOf(false) }
                    TextButton(
                        enabled = proxyUrl != null && !pairing,
                        onClick = {
                            val base = proxyUrl ?: return@TextButton
                            pairing = true
                            scope.launch {
                                val r = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                                    runCatching { link.pairThroughPan(base) }
                                }
                                pairing = false
                                snackbarHostState.showSnackbar(r.fold(
                                    { "Paired. This phone uses ΠAN Link now." },
                                    { "Pairing failed: ${it.message}" }))
                            }
                        }
                    ) { Text(if (pairing) "Pairing…" else "Pair this phone") }
                }
            }
            if (confirmForget) {
                AlertDialog(
                    onDismissRequest = { confirmForget = false },
                    title = { Text("Forget the pairing?") },
                    text = { Text("This phone stops using ΠAN Link and goes back to the backup route. To use the link again, scan a new pairing code, or tap Pair this phone.") },
                    confirmButton = {
                        TextButton(onClick = {
                            confirmForget = false
                            scope.launch(kotlinx.coroutines.Dispatchers.IO) { link.forget() }
                        }) { Text("Forget") }
                    },
                    dismissButton = { TextButton(onClick = { confirmForget = false }) { Text("Cancel") } },
                )
            }

            // Tailscale stays on underneath: the fallback, and PAN Link's way in from outside.
            // Behind Advanced, closed: people never have to see or sign in to it (the owner, Nov 15).
            // The hub hands the phone a key through PAN Link, so it joins by itself.
            if (developerMode) {
            Text("Tailscale (backup)", style = MaterialTheme.typography.titleSmall)
            Text(
                if (remoteAccessEnabled && remoteAccessStatus == "Connected")
                    "Connected${if (remoteAccessIp.isNotEmpty()) ", $remoteAccessIp" else ""}"
                else if (remoteAccessEnabled)
                    remoteAccessStatus
                else
                    "Connecting...",
                style = MaterialTheme.typography.bodySmall,
                color = if (remoteAccessStatus == "Connected") MaterialTheme.colorScheme.primary
                       else MaterialTheme.colorScheme.onSurfaceVariant
            )
            Text("Stays on as a backup. The app uses it when ΠAN Link can't reach your computer, and away from home ΠAN Link travels through it.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
            TailscaleSignIn(snackbarHostState)
            }
            }
            if (page == "phone") {
            HorizontalDivider()
            // This device's own name for ΠAN (util/PanName.kt, task 1082).
            PanNameField()
            HorizontalDivider()
            // The smart model is picked on the Models page (ModelsPage.kt, board 1222).
            // Personality (PAN voice/character — empty = default/off). One setting for the whole hub, so
            // only the owner's devices change it: a family member's edit changed it for everyone (Dec 1).
            var ownerHere by remember { mutableStateOf(false) }
            LaunchedEffect(Unit) { ownerHere = runCatching { viewModel.ownersDevice() }.getOrDefault(false) }
            if (ownerHere) {
            Text("Personality", style = MaterialTheme.typography.titleMedium)
            Text(
                "Describe how ΠAN should talk. Leave it empty for the usual ΠAN.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            var personalityInput by remember(personality) { mutableStateOf(personality) }
            OutlinedTextField(
                value = personalityInput,
                onValueChange = { personalityInput = it },
                label = { Text("How ΠAN talks") },
                placeholder = { Text("e.g. Sarcastic, witty, like Tony Stark") },
                modifier = Modifier.fillMaxWidth(),
                minLines = 2,
                maxLines = 5
            )
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                if (personalityInput != personality) {
                    Button(
                        onClick = { viewModel.setPersonality(personalityInput) },
                        modifier = Modifier.weight(1f)
                    ) { Text("Save") }
                }
                if (personality.isNotEmpty() || personalityInput.isNotEmpty()) {
                    OutlinedButton(
                        onClick = {
                            personalityInput = ""
                            viewModel.clearPersonality()
                        },
                        modifier = Modifier.weight(1f)
                    ) { Text("Turn Off") }
                }
            }

            HorizontalDivider()
            }

            // It draws its own line under itself, and nothing at all on a person's device.
            NotesDeviceSection(viewModel, snackbarHostState)

            ListenWordsSection()
            HorizontalDivider()

            // Sounds
            Text("Sounds", style = MaterialTheme.typography.titleMedium)

            // The voice picker moved to the Models page (ModelsPage.kt, board 1222), Developer options.

            SettingToggle(
                title = "Sound Effects",
                description = "Two soft notes when ΠAN mutes",
                checked = beepEnabled,
                onToggle = { viewModel.setBeep(it) }
            )

            SettingToggle(
                title = "Vibration",
                description = "A short buzz when ΠAN starts listening or something fails",
                checked = vibrationEnabled,
                onToggle = { viewModel.setVibration(it) }
            )
            }
            if (page == "pan") {
            ModelsPage(viewModel, snackbarHostState)
            }
            if (page == "phone") {
            HorizontalDivider()
            AccessoriesSection(viewModel.accessoryHub)
            HorizontalDivider()
            ShellSection()   // boards 1233, 1332
            ScreenControlSection()   // board 1323
            }
            if (page == "privacy") {
            // What goes to the smart model, one dropdown at the top (SmartModelSwitches.kt, board 1222),
            // and Anonymity with Developer options on. Owner's devices only.
            SmartModelSwitches(viewModel, snackbarHostState)
            // Privacy
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        "Incognito",
                        style = MaterialTheme.typography.bodyLarge,
                        color = if (incognitoAllowed) MaterialTheme.colorScheme.onSurface
                                else MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    Text(
                        when {
                            !incognitoAllowed -> "Turned off by your organization."
                            incognitoMode -> "On. What this phone sends is kept apart and erased when you turn this off."
                            else -> "Keeps what this phone sends apart from your memory, and erases it when you turn it off."
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
                Switch(
                    checked = incognitoMode,
                    onCheckedChange = { viewModel.setIncognitoMode(it) },
                    enabled = incognitoAllowed
                )
            }
            // Don't remember ends by itself after an hour, only if this is on (ListenMode).
            var forgetHour by remember { mutableStateOf(dev.pan.app.audio.ListenMode.forgetHourLimit) }
            SettingToggle(
                title = "End Don't remember after an hour",
                description = if (forgetHour) "After an hour ΠAN says so and starts remembering again"
                              else "Don't remember lasts until you turn it off",
                checked = forgetHour,
                onToggle = { on -> forgetHour = on; dev.pan.app.audio.ListenMode.setForgetHourLimit(context, on) }
            )
            // The lock on the Memory tab. Turning it off takes the fingerprint too.
            var memoryLock by remember { mutableStateOf(dev.pan.app.ui.memory.Fingerprint.lockOn(context)) }
            val hasFingerprint = remember { dev.pan.app.ui.memory.Fingerprint.ready(context) }
            val pinAllowed = remember { dev.pan.app.ui.memory.Pin.allowed(context) }
            SettingToggle(
                title = "Lock Memory",
                description = if (hasFingerprint) "Memory opens only with your fingerprint, and deleting asks for it again"
                              else if (pinAllowed) "This device has no fingerprint, so Memory opens with a PIN you set in ΠAN, and deleting asks for it again"
                              else "Memory opens only with a fingerprint. This device has none, so Memory stays closed here",
                checked = memoryLock,
                onToggle = { on ->
                    if (on) { memoryLock = true; dev.pan.app.ui.memory.Fingerprint.setLock(context, true) }
                    else if (hasFingerprint || pinAllowed) dev.pan.app.ui.memory.Fingerprint.ask(context, "Turn off the Memory lock", "Your fingerprint confirms it") { ok ->
                        if (ok) { memoryLock = false; dev.pan.app.ui.memory.Fingerprint.setLock(context, false) }
                    }
                }
            )
            if (!hasFingerprint && pinAllowed) {
                Text("Change the Memory PIN", style = MaterialTheme.typography.bodyLarge,
                    modifier = Modifier.fillMaxWidth().then(Modifier.clickable { dev.pan.app.ui.memory.Pin.change(context) { } }).padding(vertical = 12.dp))
            }
            if (mainViewModel != null) {
                val allDevices by mainViewModel.devices.collectAsState()
                val micOn by mainViewModel.isMicEnabled.collectAsState()
                dev.pan.app.ui.main.SensorSection(
                    devices = allDevices,
                    isMicEnabled = micOn,
                    onToggleMic = { mainViewModel.toggleMic() },
                    viewModel = mainViewModel
                )
            }
            // Keep nothing of other people (KeepOthersSwitch.kt, board 1283, Dec 8). Owner only.
            KeepOthersSwitch(viewModel, snackbarHostState)
            // Messages from your apps (MessagesSwitch.kt, board 1367, Dec 10). Owner only.
            MessagesSwitch(viewModel, snackbarHostState)
            }
            // The Data Dividend moved to Mods (board 1299, the owner Dec 7: a mod, not built in).
            if (page == "mods") { ModsPage(viewModel, snackbarHostState) }
            if (page == "pan") {
            HorizontalDivider()
            // What is running now (owner's devices, only while something runs), then How ΠAN works
            // (TierCards.kt, task 1131), then how the hub is doing (Diagnostics.kt, app 0.5.71, for everyone).
            MachinesCard(viewModel)
            // Home Assistant: connected or not, what it can switch, devices that dropped off (HomeCard.kt, board 1278).
            HomeCard(viewModel)
            RunningNowCard(viewModel)
            }
            if (page == "about") {
            // The guide (it was its own card): what ΠAN does and how to use it, with pictures.
            OutlinedButton(onClick = { page = "guide" }, modifier = Modifier.fillMaxWidth().pointedAt("guide")) { Text("How to use ΠAN") }
            HorizontalDivider()
            // App Updates — manual OTA pull. The app auto-checks ~8s after
            // launch; this button lets the user pull the update immediately.
            Text("App Updates", style = MaterialTheme.typography.titleMedium)
            // Seven taps on the version line under About turn Developer options on (its switch shows only once it
            // is on). From the third tap it says how many are left, as Android's own build number does
            // (the owner, Dec 3: he tapped the About line, which did nothing, and nothing told him).
            var versionTaps by remember { mutableIntStateOf(0) }
            val tapVersion: () -> Unit = {
                if (!developerMode) {
                    versionTaps++
                    val left = DevOptions.TAPS_TO_TURN_ON - versionTaps
                    if (left <= 0) {
                        versionTaps = 0
                        DevOptions.set(context, true)
                        scope.launch { snackbarHostState.currentSnackbarData?.dismiss(); snackbarHostState.showSnackbar("Developer options are on") }
                    } else if (versionTaps >= 3) {
                        scope.launch { snackbarHostState.currentSnackbarData?.dismiss(); snackbarHostState.showSnackbar(DevOptions.tapsLeftText(left)) }
                    }
                }
            }
            Button(
                onClick = { viewModel.checkForUpdate() },
                enabled = !updateChecking,
                modifier = Modifier.fillMaxWidth()
            ) {
                Text(if (updateChecking) (if (updateProgress != null) "Downloading…" else "Checking…") else "Check for updates")
            }
            updateProgress?.let { p ->
                LinearProgressIndicator(progress = { p }, modifier = Modifier.fillMaxWidth())
                val total = viewModel.updateTotalMb()
                Text("${(p * total).toLong()} of $total MB",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Text(
                "Gets the newest app from your computer. If there is one, Android asks to install it.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )

            HorizontalDivider()

            Text("About", style = MaterialTheme.typography.titleMedium)
            // One version line (the owner, Dec 3: two made no sense); seven taps turn Developer options on.
            Text("\u03A0AN " + dev.pan.app.BuildConfig.VERSION_NAME + " (" + dev.pan.app.BuildConfig.VERSION_CODE + ")", style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.clickable(enabled = !developerMode) { tapVersion() })
            Credits()
            HorizontalDivider()
            // Send a report: his words go to his own hub (SendReport.kt, app 0.5.71).
            SendReportSection(viewModel)
            }
            if (page == "developer") {
            // How the hub is doing (speeds, errors): a developer's page, the cards on ΠAN say the speeds.
            DiagnosticsSection(viewModel)
            HorizontalDivider()
            if (developerMode) {
                SettingToggle(
                    title = "Developer options",
                    description = "Tools for building ΠAN. Tap the version under About seven times to turn them on again.",
                    checked = true,
                    onToggle = { on -> DevOptions.set(context, on) }
                )
                OutlinedButton(onClick = onOpenHub, modifier = Modifier.fillMaxWidth()) { Text("Hub") }
                Text("What is running on your hub, and what ΠAN reads about you right now.",
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }

            HorizontalDivider()

            if (developerMode) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                OutlinedButton(
                    onClick = { viewModel.stopPanService() },
                    modifier = Modifier.weight(1f)
                ) { Text("Stop ΠAN Service") }
                Button(
                    onClick = { viewModel.forceRestartApp() },
                    modifier = Modifier.weight(1f)
                ) { Text("Force Restart") }
            }
            Text(
                "Stop = kills the foreground service (voice triggers, log shipping). " +
                "Force Restart = stop service, kill process, cold-start the app.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            }
            }

        }
    }
}

@Composable
fun SettingToggle(
    title: String,
    description: String,
    checked: Boolean,
    onToggle: (Boolean) -> Unit
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge)
            Text(description,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Switch(
            checked = checked,
            onCheckedChange = onToggle
        )
    }
}

/**
 * Glasses, headphones, watch, car, other: what is connected in each slot, and which one
 * PAN listens and speaks through (AccessoryHub has the why).
 */
@Composable
private fun AccessoriesSection(hub: dev.pan.app.accessory.AccessoryHub) {
    LaunchedEffect(Unit) { hub.start(); hub.refresh() }
    val all by hub.accessories.collectAsState()
    val chosen by hub.micKey.collectAsState()
    val routed by hub.routed.collectAsState()

    Text("Accessories", style = MaterialTheme.typography.titleMedium)
    Text("Glasses, headphones and earbuds that work with Android work with ΠAN. Pick one to talk to ΠAN through it.",
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant)

    dev.pan.app.accessory.AccessoryHub.Slot.entries.forEach { slot ->
        val inSlot = all.filter { it.slot == slot }
        Text(slot.label, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.padding(top = 4.dp))
        if (inSlot.isEmpty()) {
            Text(when (slot) {
                    dev.pan.app.accessory.AccessoryHub.Slot.GLASSES -> "None connected. Android XR glasses pair in Bluetooth settings."
                    dev.pan.app.accessory.AccessoryHub.Slot.WATCH -> "None paired."
                    dev.pan.app.accessory.AccessoryHub.Slot.CAR -> "None connected. When the phone joins a car's Bluetooth, ΠAN talks through the car and listens on the phone."
                    else -> "None connected."
                },
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        inSlot.forEach { a ->
            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(a.name, style = MaterialTheme.typography.bodyMedium)
                    val parts = listOfNotNull(a.how, "mic".takeIf { a.mic }, "speaker".takeIf { a.speaker },
                        "ΠAN is using it".takeIf { routed == a.key })
                    Text(parts.joinToString(" · "),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                // Only call audio devices can be picked here.
                if (a.mic && a.connected) {
                    Switch(checked = chosen == a.key, onCheckedChange = { on -> hub.useForVoice(if (on) a.key else null) })
                }
            }
        }
    }
    if (chosen != null && routed == null) {
        Text("The one you picked is not connected. ΠAN is using the phone until it comes back.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** What the Connection section shows, read together off the main thread. */
private data class ConnectionView(
    val loaded: Boolean = false,
    val proxyUrl: String? = null,
    val viaLink: Boolean = false,
    val linkSummary: String = "",
    val linkPaired: Boolean = false,
    val linkWay: String? = null,
)


/**
 * Tailscale sign-in, shown only while the app's own Tailscale needs it.
 *
 * Before Nov 14 a never-signed-in device only said "Connecting...": the sign-in link went to
 * logcat, and the browser it tried to open does not exist on a car head unit. Now the link is
 * a button and a QR code (sign in on your phone), and a device waiting for the tailnet admin's
 * approval says so instead of looking stuck.
 */
@Composable
private fun TailscaleSignIn(snackbarHostState: SnackbarHostState) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var st by remember { mutableStateOf(dev.pan.app.vpn.PanVpn.VpnStatus(connected = false)) }
    LaunchedEffect(Unit) {
        while (true) {
            st = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                if (dev.pan.app.vpn.PanVpn.isRunning()) dev.pan.app.vpn.PanVpn.getStatus()
                else dev.pan.app.vpn.PanVpn.VpnStatus(connected = false)
            }
            kotlinx.coroutines.delay(2_000)
        }
    }
    when {
        st.authUrl.isNotEmpty() -> {
            Text("Sign in to Tailscale so this device can reach ΠAN away from your home network.",
                style = MaterialTheme.typography.bodyMedium)
            Button(onClick = {
                if (!dev.pan.app.vpn.PanVpn.openLoginUrl(context, st.authUrl)) scope.launch {
                    snackbarHostState.showSnackbar("No browser here. Scan the code below with your phone.")
                }
            }) { Text("Sign in to Tailscale") }
            val qr = remember(st.authUrl) { qrBitmap(st.authUrl, 512) }
            if (qr != null) {
                Text("Or scan this with your phone's camera and sign in there:",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                androidx.compose.foundation.Image(
                    bitmap = qr.asImageBitmap(),
                    contentDescription = "Tailscale sign-in code",
                    modifier = Modifier.size(200.dp),
                )
            }
        }
        st.waitingForApproval -> {
            Text("Signed in. Waiting for approval: open login.tailscale.com/admin/machines on any computer and approve this device. It connects by itself after that.",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.error)
        }
    }
}

internal fun qrBitmap(text: String, size: Int): android.graphics.Bitmap? = try {
    val m = com.google.zxing.qrcode.QRCodeWriter()
        .encode(text, com.google.zxing.BarcodeFormat.QR_CODE, size, size)
    val px = IntArray(size * size) { i ->
        if (m.get(i % size, i / size)) android.graphics.Color.BLACK else android.graphics.Color.WHITE
    }
    android.graphics.Bitmap.createBitmap(px, size, size, android.graphics.Bitmap.Config.ARGB_8888)
} catch (_: Exception) { null }
