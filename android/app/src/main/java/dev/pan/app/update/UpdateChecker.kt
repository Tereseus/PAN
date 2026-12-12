package dev.pan.app.update

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import androidx.core.content.FileProvider
import dev.pan.app.BuildConfig
import dev.pan.app.network.LogShipper
import dev.pan.app.vpn.RemoteAccessManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.security.MessageDigest
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Self-update flow — checks PAN server for a newer APK and triggers an install.
 *
 * Flow:
 *   1. GET /api/v1/apk/version?app=<this app>  →  { applicationId, versionCode, sha256, apkUrl, ... }
 *      The app names itself, so a hub that keeps both the owner's test build and the public
 *      build can answer with the right one (board 1302). A hub that does not read it ignores it.
 *   2. If `applicationId == BuildConfig.APPLICATION_ID` and
 *      `versionCode  >  BuildConfig.VERSION_CODE` we have an update (UpdatePolicy.isUpdate).
 *      Another app's build is "nothing for this app", never installed.
 *   3. Download `apkUrl` to cacheDir/updates/pan-${versionCode}.apk.part, resuming
 *      with a Range request if the link drops, then rename it to pan-${versionCode}.apk.
 *      A finished file from an earlier try (installer dismissed) is reused.
 *   4. Verify sha256 against the manifest. Bail (and delete) if mismatch. Then read the file
 *      itself: the same package, the build the hub named, signed with this app's key
 *      (UpdatePolicy.refuseInstall), so a stranger's phone never gets a wrong build.
 *   5. Hand the file to the system package installer via FileProvider +
 *      ACTION_VIEW. The user gets a system "Update this app?" dialog and
 *      taps once. App data + signing key are preserved.
 *
 * One check runs at a time. The launch check and the Settings button used to run
 * together: both wrote pan-${versionCode}.apk and each one's cleanup deleted the
 * other's half-written file, so both reported "download failed". A second caller
 * now waits for the check already running and gets its result.
 *
 * No silent install — that requires device-owner privileges. The system dialog
 * is the unavoidable Android security boundary for sideloaded APKs. What we
 * eliminate is the manual "open browser → /apk/latest → find file → tap"
 * dance. After this lands, every update is one-tap from inside the app.
 *
 * Works for any future PAN-shipped Android app — the only thing app-specific
 * is `BuildConfig.APPLICATION_ID` and the FileProvider authority.
 */
@Singleton
class UpdateChecker @Inject constructor(
    private val okHttpClient: OkHttpClient,
    private val remoteAccessManager: RemoteAccessManager,
    private val logShipper: LogShipper,
) {
    /** Download progress 0..1 while an update downloads, else null (Settings shows a bar; the owner, Nov 15). */
    val progress = kotlinx.coroutines.flow.MutableStateFlow<Float?>(null)
    /** The size being downloaded, for "42 of 85 MB". */
    @Volatile var progressTotal = 0L
        private set

    companion object {
        private const val TAG = "UpdateChecker"
        // FileProvider authority declared in AndroidManifest.xml (${applicationId}.fileprovider):
        // dev.pan.app on debug builds, com.thepanproject.pan on release.
        private const val FILE_PROVIDER_AUTHORITY = "${BuildConfig.APPLICATION_ID}.fileprovider"
        // LAN fallback if Tailscale isn't up yet
        // Placeholder host only: okHttpClient's interceptor sends every request to the hub
        // HubLocator found. Was the hub's old Dell address, which read like a real fallback.
        private const val LAN_FALLBACK = "http://hub.invalid:7777"
        // Tries per download; each one resumes where the last stopped
        private const val DOWNLOAD_ATTEMPTS = 40
    }

    sealed class Result {
        object UpToDate : Result()
        data class UpdateAvailable(val versionCode: Int, val versionName: String) : Result()
        data class UpdateInstalling(val versionCode: Int, val versionName: String) : Result()
        data class Error(val message: String) : Result()
    }

    private class Manifest(
        val base: String,
        /** The app the hub's build is for; empty when the hub has none. */
        val appId: String,
        val versionCode: Int,
        val versionName: String,
        val apkPath: String,
        val sha256: String,
        val apkSize: Long,
        /** Builds the hub has a small patch from (/apk/latest?patch_from=<code>). */
        val patches: Set<Int> = emptySet(),
        /** Each patch's size in bytes, by the build it starts from, for the percent at the top. */
        val patchBytes: Map<Int, Long> = emptyMap(),
    )

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var running: Deferred<Result>? = null

    /** This device has been paired with a computer. */
    fun paired(): Boolean = runCatching { remoteAccessManager.link.isPaired() }.getOrDefault(true)

    /**
     * Asks the server what it has, without downloading. Used to say "update found"
     * or "up to date" before the download starts. Never throws.
     */
    suspend fun check(): Result = withContext(Dispatchers.IO) {
        try {
            val m = fetchManifest()
            if (UpdatePolicy.isUpdate(m.appId, m.versionCode, BuildConfig.APPLICATION_ID, BuildConfig.VERSION_CODE))
                Result.UpdateAvailable(m.versionCode, m.versionName)
            else Result.UpToDate
        } catch (e: Exception) {
            Result.Error(e.message ?: "unknown")
        }
    }

    /**
     * Check, download, verify, install. Safe to call from app start and from the
     * Settings button at the same time (see the class comment). Never throws;
     * failures come back as Result.Error.
     */
    suspend fun checkAndInstall(context: Context): Result {
        val job = synchronized(this) {
            running?.takeIf { it.isActive }
                ?: scope.async { runCheck(context.applicationContext) }.also { running = it }
        }
        return job.await()
    }

    private fun fetchManifest(): Manifest {
        val base = remoteAccessManager.getTailscaleBaseUrl() ?: LAN_FALLBACK
        val req = Request.Builder().url("$base/api/v1/apk/version?app=${BuildConfig.APPLICATION_ID}").build()
        okHttpClient.newCall(req).execute().use { resp ->
            // A hub with no build to hand out answers 404: nothing newer, not an error. (Every hub
            // but the first is like that until builds come from a store.)
            if (resp.code == 404) return Manifest(base, "", -1, "", "/apk/latest", "", 0L)
            if (!resp.isSuccessful) throw IOException("version endpoint HTTP ${resp.code}")
            val json = JSONObject(resp.body?.string() ?: throw IOException("empty version body"))
            // Never install a different app over ourselves: a build for another app (the owner's
            // test build to the public app) is nothing for this one (UpdatePolicy.isUpdate). It
            // was an error at every start before (board 1302).
            return Manifest(
                base = base,
                appId = json.optString("applicationId"),
                versionCode = json.optInt("versionCode", -1),
                versionName = json.optString("versionName"),
                apkPath = json.optString("apkUrl", "/apk/latest"),
                sha256 = json.optString("sha256"),
                apkSize = json.optLong("apkSize", 0L),
                patches = json.optJSONArray("patches")?.let { a -> (0 until a.length()).map { a.optInt(it) }.toSet() } ?: emptySet(),
                patchBytes = json.optJSONObject("patch_bytes")?.let { o ->
                    o.keys().asSequence().mapNotNull { k -> k.toIntOrNull()?.let { it to o.optLong(k) } }.toMap()
                } ?: emptyMap(),
            )
        }
    }

    /** The top of Home says "Updating N%" while this runs and "Installing" at the hand off (UpdateStatus). */
    private fun runCheck(context: Context): Result {
        val r = runSteps(context)
        if (r !is Result.UpdateInstalling) UpdateStatus.done()
        return r
    }

    private fun runSteps(context: Context): Result {
        try {
            logShipper.info("update", "Update check starting (app=${BuildConfig.VERSION_CODE} ${BuildConfig.VERSION_NAME})")
            val m = fetchManifest()

            if (!UpdatePolicy.isUpdate(m.appId, m.versionCode, BuildConfig.APPLICATION_ID, BuildConfig.VERSION_CODE)) {
                if (m.appId.isNotEmpty() && m.appId != BuildConfig.APPLICATION_ID) {
                    logShipper.info("update", "Update check: the hub's build is for ${m.appId}, not ${BuildConfig.APPLICATION_ID}: nothing for this app")
                    return Result.UpToDate
                }
                Log.i(TAG, "Up to date — server=${m.versionCode}, app=${BuildConfig.VERSION_CODE}")
                logShipper.info("update", "Update check: server=${m.versionCode} app=${BuildConfig.VERSION_CODE} → up to date")
                return Result.UpToDate
            }

            Log.i(TAG, "Update available: ${BuildConfig.VERSION_CODE} → ${m.versionCode} (${m.versionName})")
            logShipper.info("update", "Update available: ${BuildConfig.VERSION_CODE} → ${m.versionCode} (${m.versionName}), downloading...")
            UpdateStatus.updating(0)

            // Download
            // Over Tailscale when it is up: PAN Link stalls on big transfers (Nov 15), and the
            // route the manifest came over is usually the link.
            val bulkBase = remoteAccessManager.getTailnetOnlyBaseUrl()
            if (bulkBase != null) logShipper.info("update", "Downloading over Tailscale")
            // Only what changed first (the owner, Nov 29: "why do I have to download the whole
            // thing?"). The hub makes a patch from each of its last few builds, about 0.2 MB
            // between two in a row against 74 MB for the whole file. Anything wrong with it, and
            // the whole build is downloaded as before.
            var apkFile = patchedApk(context, m, bulkBase ?: m.base, keepUrl = bulkBase != null)
            if (apkFile != null && m.sha256.isNotEmpty() && !sha256(apkFile).equals(m.sha256, ignoreCase = true)) {
                logShipper.info("update", "The patched build did not match the hub's sha256, downloading the whole build")
                apkFile.delete()
                apkFile = null
            }
            if (apkFile == null) apkFile = downloadApk(context, (bulkBase ?: m.base) + m.apkPath, m.versionCode, m.apkSize, keepUrl = bulkBase != null)
            if (apkFile == null) {
                logShipper.info("update", "Update check: download failed for version ${m.versionCode}")
                return Result.Error("download failed")
            }

            // Verify. A build the hub gives no sha256 for is not installed: the check used to be
            // skipped for it.
            if (m.sha256.isEmpty()) {
                logShipper.info("update", "Update check: the hub gave no sha256 for version ${m.versionCode}, refusing install")
                apkFile.delete()
                return Result.Error("the hub gave no checksum for the update")
            }
            UpdateStatus.updating(95)
            run {
                val actual = sha256(apkFile)
                if (!actual.equals(m.sha256, ignoreCase = true)) {
                    Log.w(TAG, "sha256 mismatch — expected=${m.sha256} actual=$actual")
                    logShipper.info("update", "Update check: sha256 mismatch expected=${m.sha256} actual=$actual — refusing install")
                    apkFile.delete()
                    return Result.Error("sha256 mismatch — refusing install")
                }
                Log.i(TAG, "sha256 verified ($actual)")
                logShipper.info("update", "sha256 verified for version ${m.versionCode}")
            }
            // The file itself: this app, the build the hub named, this app's signing key.
            refuseInstall(context, apkFile, m.versionCode)?.let { why ->
                logShipper.info("update", "Update check: not installing version ${m.versionCode}: $why")
                apkFile.delete()
                return Result.Error(why)
            }

            // Trigger install
            UpdateStatus.installing()
            logShipper.info("update", "Launching system installer for version ${m.versionCode} (${m.versionName})")
            if (!triggerInstall(context, apkFile)) {
                // Android's page for "install unknown apps" was opened. Said in words, or the
                // person lands on a settings page with no idea why.
                return Result.Error("allow ΠAN to install its own update on the page that just opened, then tap Check for updates again")
            }
            return Result.UpdateInstalling(m.versionCode, m.versionName)
        } catch (e: Exception) {
            Log.w(TAG, "checkAndInstall error: ${e.message}")
            logShipper.info("update", "Update check error: ${e.message}")
            return Result.Error(e.message ?: "unknown")
        }
    }

    /**
     * The new build made from the hub's patch and the build this phone has installed, or null
     * (no patch from this build, a download or memory problem). The caller checks sha256.
     */
    private fun patchedApk(context: Context, m: Manifest, base: String, keepUrl: Boolean): File? {
        if (BuildConfig.VERSION_CODE !in m.patches || m.apkSize <= 0 || m.apkSize > Int.MAX_VALUE) return null
        val dir = File(context.cacheDir, "updates").apply { mkdirs() }
        val file = File(dir, "pan-${m.versionCode}.apk")
        // A whole build finished on an earlier try: downloadApk reuses it
        if (file.exists() && file.length() == m.apkSize) return null
        return runCatching {
            val t = System.currentTimeMillis()
            val req = Request.Builder().url("$base/apk/latest?patch_from=${BuildConfig.VERSION_CODE}&app=${BuildConfig.APPLICATION_ID}")
                .apply { if (keepUrl) header(dev.pan.app.di.NetworkModule.KEEP_URL, "1") }
                .build()
            val patch = okHttpClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) throw IOException("patch HTTP ${resp.code}")
                val body = resp.body ?: throw IOException("empty patch")
                // Read in pieces so the top line can count it: 0 to 80% is the patch arriving.
                val size = m.patchBytes[BuildConfig.VERSION_CODE]?.takeIf { it > 0 } ?: body.contentLength()
                val out = java.io.ByteArrayOutputStream(if (size in 1..Int.MAX_VALUE) size.toInt() else 64 * 1024)
                body.byteStream().use { input ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        out.write(buf, 0, n)
                        if (size > 0) UpdateStatus.updating(UpdateStatus.span(out.size().toFloat() / size, 0, 80))
                    }
                }
                out.toByteArray().also { if (it.isEmpty()) throw IOException("empty patch") }
            }
            // The installed file is the exact build the hub made the patch from. Both builds are
            // 327 MB: the old one is mapped in place as zstd's dictionary and the patch is
            // written straight into the mapped new file, so neither is held in memory (on the PC,
            // 202 to 204: 1.4 s, 11 MB of heap).
            val part = File(dir, "pan-${m.versionCode}.apk.part").apply { delete() }
            java.io.RandomAccessFile(context.applicationInfo.sourceDir, "r").use { oldFile ->
                java.io.RandomAccessFile(part, "rw").use { newFile ->
                    val oc = oldFile.channel
                    val ob = oc.map(java.nio.channels.FileChannel.MapMode.READ_ONLY, 0, oc.size())
                    val nb = newFile.channel.map(java.nio.channels.FileChannel.MapMode.READ_WRITE, 0, m.apkSize)
                    val pb = java.nio.ByteBuffer.allocateDirect(patch.size).put(patch).also { it.flip() }
                    com.github.luben.zstd.ZstdDictDecompress(ob, true).use { dict ->
                        com.github.luben.zstd.ZstdDecompressCtx().use { d ->
                            d.loadDict(dict)
                            val n = d.decompressDirectByteBuffer(nb, 0, m.apkSize.toInt(), pb, 0, patch.size)
                            if (n.toLong() != m.apkSize) throw IOException("patch gave $n bytes, not ${m.apkSize}")
                        }
                    }
                    nb.force()
                }
            }
            if (!part.renameTo(file)) { part.delete(); throw IOException("could not rename") }
            UpdateStatus.updating(90)
            logShipper.info("update", "Made ${m.versionName} from a ${patch.size / 1000} KB patch in ${System.currentTimeMillis() - t} ms")
            file
        }.onFailure {
            Log.w(TAG, "patch failed: ${it.message}")
            logShipper.info("update", "No patch used (${it.javaClass.simpleName}: ${it.message}), downloading the whole build")
            file.delete()
        }.getOrNull()
    }

    private fun downloadApk(context: Context, url: String, versionCode: Int, expectedSize: Long, keepUrl: Boolean = false): File? {
        val dir = File(context.cacheDir, "updates").apply { mkdirs() }
        val file = File(dir, "pan-$versionCode.apk")
        val part = File(dir, "pan-$versionCode.apk.part")

        // Clean up other versions' APKs so cacheDir doesn't balloon
        dir.listFiles()?.forEach { f ->
            if (f.name.startsWith("pan-") && f.name != file.name && f.name != part.name) {
                runCatching { f.delete() }
            }
        }

        // Finished on an earlier try (installer dismissed): the caller still checks sha256
        if (file.exists() && (expectedSize <= 0 || file.length() == expectedSize)) {
            Log.i(TAG, "Reusing downloaded ${file.name}")
            return file
        }
        file.delete()

        var done = false
        // The in-app tailnet link stalls now and then mid-file; each stall costs a 30 s read
        // timeout and the next try resumes. Three tries got 0.4.107 nowhere on the phone (Nov 15,
        // the hub sends the whole 85 MB in 14 s), so keep resuming while each try gets further.
        var stuck = 0
        var lastLength = -1L
        progressTotal = expectedSize
        progress.value = if (expectedSize > 0) (part.length().toFloat() / expectedSize).coerceIn(0f, 1f) else 0f
        try {
        for (attempt in 1..DOWNLOAD_ATTEMPTS) {
            if (expectedSize > 0 && part.length() > expectedSize) part.delete()
            if (expectedSize > 0 && part.length() == expectedSize) { done = true; break }
            val start = part.length()
            if (attempt > 1) {
                if (start <= lastLength) { if (++stuck >= 2) break } else stuck = 0
            }
            lastLength = start
            val req = Request.Builder().url(url)
                .apply { if (start > 0) header("Range", "bytes=$start-") }
                .apply { if (keepUrl) header(dev.pan.app.di.NetworkModule.KEEP_URL, "1") }
                .build()
            try {
                okHttpClient.newCall(req).execute().use { resp ->
                    when {
                        // The server's APK changed under us: start over
                        resp.code == 416 -> part.delete()
                        !resp.isSuccessful -> Log.w(TAG, "download HTTP ${resp.code}")
                        else -> resp.body?.byteStream()?.use { input ->
                            // 206 = resumed where we stopped; 200 = the whole file again
                            FileOutputStream(part, resp.code == 206).use { out ->
                                val buf = ByteArray(64 * 1024)
                                var have = if (resp.code == 206) start else 0L
                                while (true) {
                                    val n = input.read(buf)
                                    if (n < 0) break
                                    out.write(buf, 0, n)
                                    have += n
                                    if (expectedSize > 0) {
                                        progress.value = (have.toFloat() / expectedSize).coerceIn(0f, 1f)
                                        UpdateStatus.updating(UpdateStatus.span(have.toFloat() / expectedSize, 0, 90))
                                    }
                                }
                            }
                            if (expectedSize <= 0) done = true
                        }
                    }
                }
            } catch (e: IOException) {
                Log.w(TAG, "download attempt $attempt stopped at ${part.length()} bytes: ${e.message}")
                logShipper.info("update", "Download try $attempt stopped at ${part.length() / 1_000_000} of ${expectedSize / 1_000_000} MB: ${e.message}")
            }
            if (done || (expectedSize > 0 && part.length() == expectedSize)) { done = true; break }
        }
        } finally { progress.value = null }

        if (!done) {
            Log.w(TAG, "download incomplete: expected=$expectedSize actual=${part.length()}")
            return null
        }
        if (!part.renameTo(file)) {
            Log.w(TAG, "could not rename ${part.name}")
            part.delete()
            return null
        }
        Log.i(TAG, "Downloaded ${file.length()} bytes → ${file.absolutePath}")
        return file
    }

    private fun sha256(file: File): String {
        val md = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buf = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buf)
                if (n <= 0) break
                md.update(buf, 0, n)
            }
        }
        return md.digest().joinToString("") { "%02x".format(it) }
    }

    /** Why the downloaded file must not be installed, or null (UpdatePolicy.refuseInstall). Never throws. */
    private fun refuseInstall(context: Context, apkFile: File, wantCode: Int): String? = runCatching {
        val pm = context.packageManager
        // The int flags form works on every Android this app runs on (31 and up).
        val flags = android.content.pm.PackageManager.GET_SIGNING_CERTIFICATES
        @Suppress("DEPRECATION") val file = pm.getPackageArchiveInfo(apkFile.path, flags)
        @Suppress("DEPRECATION") val mine = pm.getPackageInfo(context.packageName, flags)
        val fileSigners = signerDigests(file)
        if (file == null || fileSigners.isEmpty()) logShipper.info("update", "Could not read the update file's package or key: Android's installer decides")
        UpdatePolicy.refuseInstall(
            filePackage = file?.packageName,
            fileCode = file?.longVersionCode,
            fileSigners = fileSigners,
            myPackage = context.packageName,
            wantCode = wantCode,
            mySigners = signerDigests(mine),
        )
    }.onFailure { Log.w(TAG, "could not read the update file: ${it.message}") }.getOrNull()

    /** SHA-256 of each signing certificate: the signers, or one signer with the keys it rotated from. */
    private fun signerDigests(info: android.content.pm.PackageInfo?): Set<String> {
        val s = info?.signingInfo ?: return emptySet()
        val sigs = if (s.hasMultipleSigners()) s.apkContentsSigners else s.signingCertificateHistory
        return sigs.orEmpty().map { sig ->
            MessageDigest.getInstance("SHA-256").digest(sig.toByteArray()).joinToString("") { "%02x".format(it) }
        }.toSet()
    }

    /** True when Android's installer was opened; false when its permission page was. */
    private fun triggerInstall(context: Context, apkFile: File): Boolean {
        // Android 8+ requires the calling app to hold REQUEST_INSTALL_PACKAGES
        // AND the user must grant "Install unknown apps" for this app once in
        // system settings. If that isn't granted, kick the user there with a
        // deep link — they grant it once and the next update flow sails through.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            !context.packageManager.canRequestPackageInstalls()) {
            Log.i(TAG, "Install-unknown-apps permission not granted — opening settings")
            val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES).apply {
                data = Uri.parse("package:${context.packageName}")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            runCatching { context.startActivity(intent) }
            UpdateStatus.done()
            return false
        }

        val uri = FileProvider.getUriForFile(context, FILE_PROVIDER_AUTHORITY, apkFile)
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        Log.i(TAG, "Launching system installer for ${apkFile.name}")
        runCatching { context.startActivity(intent) }
            .onFailure { Log.w(TAG, "startActivity failed: ${it.message}") }
        return true
    }
}
