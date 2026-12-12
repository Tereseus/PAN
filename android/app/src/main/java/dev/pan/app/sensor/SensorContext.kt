package dev.pan.app.sensor

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.location.Geocoder
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Bundle
import android.os.Looper
import java.util.Locale
import android.util.Log
import androidx.core.content.ContextCompat
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject
import javax.inject.Singleton

/**
 * PAN Sensor Context — collects all available sensor data into a context envelope
 * that gets attached to every AI request (voice queries, photos, terminal commands).
 *
 * Phone sensors: GPS, compass, accelerometer, gyroscope, barometer, light, proximity, step counter
 * Pendant sensors: gas, spectrometer, temperature, humidity (via BLE, future)
 *
 * Each sensor can be toggled on/off in settings. When off, its data is null in the envelope.
 */
@Singleton
class SensorContext @Inject constructor(
    @ApplicationContext private val context: Context
) : SensorEventListener, LocationListener {

    companion object {
        private const val TAG = "PanSensor"

        /**
         * A car unit (Joying and the like) has no real battery; a phone or tablet always has one.
         * Some units report none; the owner's Joying (Dec 4) reports a fake one that is "present"
         * with status and health unknown and nothing charging it, which no phone ever does.
         */
        fun isCarUnit(ctx: Context): Boolean = runCatching {
            val b = ctx.registerReceiver(null, android.content.IntentFilter(android.content.Intent.ACTION_BATTERY_CHANGED))
                ?: return@runCatching false
            val present = b.getBooleanExtra(android.os.BatteryManager.EXTRA_PRESENT, true)
            carBattery(present,
                b.getIntExtra(android.os.BatteryManager.EXTRA_STATUS, -1),
                b.getIntExtra(android.os.BatteryManager.EXTRA_HEALTH, -1),
                b.getIntExtra(android.os.BatteryManager.EXTRA_PLUGGED, -1))
        }.getOrDefault(false)

        /** Pure: a battery that is not there, or a fake one (status and health unknown, never charging). */
        fun carBattery(present: Boolean, status: Int, health: Int, plugged: Int): Boolean =
            !present || (status == android.os.BatteryManager.BATTERY_STATUS_UNKNOWN &&
                health == android.os.BatteryManager.BATTERY_HEALTH_UNKNOWN && plugged == 0)
    }

    /**
     * In the car now: the car's name (its Bluetooth audio, from AccessoryHub) or "car unit" when this
     * device is the car's own screen. Sent with every turn as "car", so the hub knows he is in the
     * car (service/src/intuition/where.js, Nov 26). Null when not in a car.
     */
    @Volatile var car: String? = null
    private val carUnit by lazy { isCarUnit(context) }

    private val sensorManager = context.getSystemService(Context.SENSOR_SERVICE) as SensorManager
    private val locationManager = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager

    // Latest sensor readings
    var gps: GpsReading? = null; private set
    @Volatile var address: String? = null; private set  // reverse geocoded address
    @Volatile private var geocoding = false
    private val GPS_EVERY_MS = 30_000L
    private val GPS_AFTER_METERS = 25f
    private var geocodedAt: android.location.Location? = null
    private var geocodedAtMs = 0L
    var compass: Float? = null; private set          // degrees from north
    var accelerometer: FloatArray? = null; private set  // x, y, z m/s²
    var gyroscope: FloatArray? = null; private set      // x, y, z rad/s
    var barometer: Float? = null; private set           // hPa
    var light: Float? = null; private set               // lux
    var proximity: Float? = null; private set           // cm (usually 0 or max)
    var stepCount: Int? = null; private set

    // Pendant sensors (populated via BLE)
    var gasReadings: Map<String, Double>? = null
    var temperature: Float? = null
    var humidity: Float? = null
    var spectrometerData: FloatArray? = null

    // Toggles — controlled from settings / sensor dashboard
    // These control what PAN is allowed to use, NOT the device hardware
    var cameraEnabled = true   // PAN can take photos
    var gpsEnabled = true
    var compassEnabled = true
    var accelerometerEnabled = true
    var gyroscopeEnabled = false  // off by default (noisy, high frequency)
    var barometerEnabled = true
    var lightEnabled = true
    var proximityEnabled = true
    var stepCounterEnabled = false  // off by default

    // Pendant toggles
    var gasEnabled = true
    var temperatureEnabled = true
    var humidityEnabled = true
    var spectrometerEnabled = true

    private var started = false

    /**
     * Generic sensor enable/disable by PAN sensor ID.
     * Maps dashboard sensor IDs to actual hardware toggle flags.
     * Returns true if the sensor ID was recognized.
     */
    fun setSensorEnabled(sensorId: String, enabled: Boolean): Boolean {
        return when (sensorId) {
            "gps" -> { gpsEnabled = enabled; if (!enabled) { try { locationManager.removeUpdates(this) } catch (_: Exception) {} } else if (started) { startGps() }; true }
            "accel_gyro" -> { accelerometerEnabled = enabled; gyroscopeEnabled = enabled; true }
            "ambient_light" -> { lightEnabled = enabled; true }
            "barometer" -> { barometerEnabled = enabled; true }
            // Pendant sensors (will send BLE command when connected)
            "gas" -> { gasEnabled = enabled; true }
            "uv", "thermal", "ir", "spectrometer" -> { spectrometerEnabled = enabled; true }
            "temperature" -> { temperatureEnabled = enabled; true }
            "humidity" -> { humidityEnabled = enabled; true }
            "compass" -> { compassEnabled = enabled; true }
            "proximity" -> { proximityEnabled = enabled; true }
            "step_counter" -> { stepCounterEnabled = enabled; true }
            "camera" -> { cameraEnabled = enabled; true }
            // microphone is handled separately (STT engine)
            "microphone" -> true
            else -> { Log.w(TAG, "Unknown sensor ID: $sensorId"); false }
        }
    }

    fun start() {
        if (started) return
        started = true
        Log.i(TAG, "Starting sensor collection")

        // Register phone sensors
        registerSensor(Sensor.TYPE_MAGNETIC_FIELD)      // compass
        registerSensor(Sensor.TYPE_ACCELEROMETER)
        registerSensor(Sensor.TYPE_GYROSCOPE)
        registerSensor(Sensor.TYPE_PRESSURE)             // barometer
        registerSensor(Sensor.TYPE_LIGHT)
        registerSensor(Sensor.TYPE_PROXIMITY)
        registerSensor(Sensor.TYPE_STEP_COUNTER)

        // Start GPS
        startGps()
    }

    fun stop() {
        started = false
        sensorManager.unregisterListener(this)
        try { locationManager.removeUpdates(this) } catch (_: Exception) {}
    }

    private fun registerSensor(type: Int) {
        val sensor = sensorManager.getDefaultSensor(type)
        if (sensor != null) {
            // SENSOR_DELAY_NORMAL = ~200ms updates, good balance of power/freshness
            sensorManager.registerListener(this, sensor, SensorManager.SENSOR_DELAY_NORMAL)
        }
    }

    private fun startGps() {
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION)
            != PackageManager.PERMISSION_GRANTED) {
            Log.w(TAG, "No GPS permission")
            return
        }
        try {
            // Try multiple providers — FUSED may not be available on all devices
            val providers = listOf(
                LocationManager.FUSED_PROVIDER,
                LocationManager.GPS_PROVIDER,
                LocationManager.NETWORK_PROVIDER
            )
            for (provider in providers) {
                try {
                    if (locationManager.isProviderEnabled(provider)) {
                        // A fix at most every half minute, and only after 25 m. It was every 5 s
                        // and 5 m, an old setting nothing needed (the owner asked why, 2026-11-19):
                        // where the phone is goes into a turn as background, and a place half a
                        // minute old is the same place.
                        locationManager.requestLocationUpdates(
                            provider, GPS_EVERY_MS, GPS_AFTER_METERS, this, Looper.getMainLooper()
                        )
                        Log.i(TAG, "GPS using provider: $provider")
                        break
                    }
                } catch (e: Exception) {
                    Log.w(TAG, "Provider $provider failed: ${e.message}")
                }
            }
            // Get last known from any provider
            val last = providers.firstNotNullOfOrNull { p ->
                try { locationManager.getLastKnownLocation(p) } catch (_: Exception) { null }
            }
            if (last != null) {
                onLocationChanged(last)
                Log.i(TAG, "GPS initial: ${last.latitude}, ${last.longitude}")
            } else {
                Log.w(TAG, "No last known location from any provider")
            }
        } catch (e: Exception) {
            Log.w(TAG, "GPS start failed: ${e.message}")
        }
    }

    // --- Sensor callbacks ---

    override fun onSensorChanged(event: SensorEvent) {
        when (event.sensor.type) {
            Sensor.TYPE_MAGNETIC_FIELD -> {
                // Simple compass heading from magnetic field X/Y
                val x = event.values[0]
                val y = event.values[1]
                compass = Math.toDegrees(Math.atan2(y.toDouble(), x.toDouble())).toFloat()
            }
            Sensor.TYPE_ACCELEROMETER -> accelerometer = event.values.copyOf()
            Sensor.TYPE_GYROSCOPE -> gyroscope = event.values.copyOf()
            Sensor.TYPE_PRESSURE -> barometer = event.values[0]
            Sensor.TYPE_LIGHT -> light = event.values[0]
            Sensor.TYPE_PROXIMITY -> proximity = event.values[0]
            Sensor.TYPE_STEP_COUNTER -> stepCount = event.values[0].toInt()
        }
    }

    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}

    override fun onLocationChanged(location: Location) {
        gps = GpsReading(
            lat = location.latitude,
            lng = location.longitude,
            altitude = if (location.hasAltitude()) location.altitude else null,
            speed = if (location.hasSpeed()) location.speed.toDouble() else null,
            accuracy = if (location.hasAccuracy()) location.accuracy.toDouble() else null,
            bearing = if (location.hasBearing()) location.bearing.toDouble() else null,
            atMs = System.currentTimeMillis()
        )
        // The address for this place, best effort. The lookup asks the network and can take
        // seconds: it ran right here, on the main thread, at every fix (every 5 s while moving).
        // Now it runs on its own thread, one at a time, and only after 50 m or a minute.
        val nowMs = android.os.SystemClock.elapsedRealtime()
        val moved = geocodedAt?.distanceTo(location) ?: Float.MAX_VALUE
        if (!geocoding && (moved > 50f || nowMs - geocodedAtMs > 60_000L)) {
            geocoding = true
            geocodedAt = location
            geocodedAtMs = nowMs
            Thread({
                try {
                    val geocoder = Geocoder(context, Locale.getDefault())
                    val results = geocoder.getFromLocation(location.latitude, location.longitude, 1)
                    if (!results.isNullOrEmpty()) {
                        val a = results[0]
                        address = listOfNotNull(
                            a.subThoroughfare, a.thoroughfare, a.locality, a.adminArea, a.countryCode
                        ).joinToString(", ")
                    }
                } catch (e: Exception) {
                    Log.w(TAG, "Geocode failed: ${e.message}")
                } finally {
                    geocoding = false
                }
            }, "pan-geocode").start()
        }
    }

    /**
     * Build the context envelope — only includes enabled sensors with non-null readings.
     * This gets attached to every AI request.
     */
    private var wifiCache: Pair<Long, String?> = 0L to null
    private fun wifiId(): String? {
        val now = android.os.SystemClock.elapsedRealtime()
        if (now - wifiCache.first < 30_000) return wifiCache.second
        val v = wifiIdOf(context)
        wifiCache = now to v
        return v
    }

    fun getContextEnvelope(): Map<String, Any?> {
        val phoneSensors = mutableMapOf<String, Any?>()

        if (gpsEnabled && gps != null) {
            phoneSensors["gps"] = mapOf(
                "lat" to gps!!.lat,
                "lng" to gps!!.lng,
                "altitude" to gps!!.altitude,
                "speed" to gps!!.speed,
                "accuracy" to gps!!.accuracy,
                "bearing" to gps!!.bearing,
                "address" to address,
                // How old the fix is (board 1058): indoors the last fix keeps being sent, and the hub
                // learns a Wi-Fi network's place only from a fresh one.
                "age_s" to (if (gps!!.atMs > 0) (System.currentTimeMillis() - gps!!.atMs) / 1000 else null)
            )
        }
        // The Wi-Fi network this phone is on, as a short hash, never its name (board 1058): the hub
        // learns where each network is from fresh fixes and uses it when GPS has none indoors.
        wifiId()?.let { phoneSensors["wifi"] = mapOf("id" to it) }
        if (compassEnabled && compass != null) phoneSensors["compass"] = compass
        if (accelerometerEnabled && accelerometer != null) {
            phoneSensors["accelerometer"] = mapOf(
                "x" to accelerometer!![0], "y" to accelerometer!![1], "z" to accelerometer!![2]
            )
        }
        if (gyroscopeEnabled && gyroscope != null) {
            phoneSensors["gyroscope"] = mapOf(
                "x" to gyroscope!![0], "y" to gyroscope!![1], "z" to gyroscope!![2]
            )
        }
        if (barometerEnabled && barometer != null) phoneSensors["barometer_hpa"] = barometer
        if (lightEnabled && light != null) phoneSensors["light_lux"] = light
        if (proximityEnabled && proximity != null) phoneSensors["proximity_cm"] = proximity
        if (stepCounterEnabled && stepCount != null) phoneSensors["steps"] = stepCount

        val pendantSensors = mutableMapOf<String, Any?>()
        if (gasEnabled && gasReadings != null) pendantSensors["gas"] = gasReadings
        if (temperatureEnabled && temperature != null) pendantSensors["temperature_c"] = temperature
        if (humidityEnabled && humidity != null) pendantSensors["humidity_pct"] = humidity
        if (spectrometerEnabled && spectrometerData != null) pendantSensors["spectrometer"] = spectrometerData?.toList()

        // tz: the phone's own zone, which is his. His computers keep his job's zone, so the
        // hub cannot know his day from its clock (service/src/intuition/time.js).
        val envelope = mutableMapOf<String, Any?>(
            "timestamp" to System.currentTimeMillis(),
            "tz" to java.util.TimeZone.getDefault().id
        )
        if (phoneSensors.isNotEmpty()) envelope["phone"] = phoneSensors
        (car ?: if (carUnit) "car unit" else null)?.let { envelope["car"] = it }
        if (pendantSensors.isNotEmpty()) envelope["pendant"] = pendantSensors
        // What was on the screen when he called ΠAN as the phone's assistant, for 30 s (assist/PanAssistant.kt).
        dev.pan.app.assist.AssistScreen.fresh()?.let { envelope["screen"] = it }

        return envelope
    }
}

/** A short hash of the connected Wi-Fi network's name, or null (no Wi-Fi, or Android hides the name). */
private fun wifiIdOf(context: Context): String? = try {
    @Suppress("DEPRECATION")
    val ssid = (context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? android.net.wifi.WifiManager)
        ?.connectionInfo?.ssid?.trim('"')
    if (ssid.isNullOrBlank() || ssid == "<unknown ssid>") null
    else java.security.MessageDigest.getInstance("SHA-256").digest(("pan-wifi:" + ssid).toByteArray())
        .take(6).joinToString("") { "%02x".format(it) }
} catch (_: Exception) { null }

data class GpsReading(
    val lat: Double,
    val lng: Double,
    val altitude: Double?,
    val speed: Double?,
    val accuracy: Double?,
    val bearing: Double?,
    val atMs: Long = 0L
)
