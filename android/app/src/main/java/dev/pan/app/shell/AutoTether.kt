package dev.pan.app.shell

/**
 * USB tethering on by itself (board 1232, the owner Dec 5 2026: every time he gets in the car he
 * plugs the phone in and has to switch USB tethering on by hand). Pure: what to do when the phone
 * is plugged into a computer or car screen (a USB host, not a charger).
 *
 * The phone cannot see who the host is before it shares a network with it, so it goes by what it
 * can see: the Bluetooth devices it is connected to right then. A host is known once one of the
 * person's own ΠAN devices (the car screen, his PCs) said hello over the cable after a tether, and
 * the phone kept the Bluetooth devices connected at that moment as that host's sign ([learn]).
 * Mode (pref pan_shell "auto_tether"): "off" (default) does nothing; "known" turns it on for a
 * known host and asks once for any other; "always" turns it on for every host. An unknown host
 * never gets the phone's internet without a yes. Switching it on needs ΠAN's shell (usb_tether).
 */
object AutoTether {
    data class KnownHost(val deviceId: String, val name: String, val bluetooth: Set<String>)

    sealed class Decision {
        data class TurnOn(val why: String) : Decision()
        data class Ask(val why: String) : Decision()
        data class Nothing(val why: String) : Decision()
    }

    fun decide(
        mode: String,
        usbHost: Boolean,
        tetherOn: Boolean,
        bluetoothNow: Set<String>,
        known: List<KnownHost>,
        askedThisPlug: Boolean,
    ): Decision {
        if (mode != "known" && mode != "always") return Decision.Nothing("auto tethering is off")
        if (!usbHost) return Decision.Nothing("not plugged into a computer or car screen")
        if (tetherOn) return Decision.Nothing("tethering is already on")
        if (mode == "always") return Decision.TurnOn("on for every cable")
        val host = known.firstOrNull { k -> k.bluetooth.isNotEmpty() && k.bluetooth.any { it in bluetoothNow } }
        if (host != null) return Decision.TurnOn("plugged into ${host.name}")
        return if (askedThisPlug) Decision.Nothing("already asked for this cable") else Decision.Ask("a cable ΠAN does not know yet")
    }

    /** After a ΠAN device of the same person said hello over the cable: keep the Bluetooth seen now as its sign. */
    fun learn(known: List<KnownHost>, deviceId: String, name: String, bluetoothNow: Set<String>): List<KnownHost> {
        if (bluetoothNow.isEmpty()) return known
        val old = known.firstOrNull { it.deviceId == deviceId }
        val merged = KnownHost(deviceId, name, (old?.bluetooth ?: emptySet()) + bluetoothNow)
        return known.filter { it.deviceId != deviceId } + merged
    }
}
