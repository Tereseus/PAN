package dev.pan.app.update

/**
 * When the app fetches a new build without being asked. The build is 219 MB since ΠAN's voice is
 * inside it (0.5.38), and the check at launch used to fetch it on any network, at any moment: on
 * 2026-11-19 it came down in the middle of a call. The Settings button fetches it whenever asked.
 */
object UpdatePolicy {
    /** At launch: only on a network that is not metered (home Wi-Fi), and never during a call. */
    fun fetchAtLaunch(metered: Boolean, inCall: Boolean): Boolean = !metered && !inCall

    /**
     * The hub's build is one this app may take: the same app, and newer. A hub that hands out
     * another app's build (the owner's test build, dev.pan.app, to the public app,
     * com.thepanproject.pan, or the other way round) has nothing for this app: that is "up to
     * date", like a hub with no build at all, not an error at every start (board 1302).
     */
    fun isUpdate(hubApp: String, hubCode: Int, myApp: String, myCode: Int): Boolean =
        hubApp == myApp && hubCode > myCode

    /**
     * Why a downloaded build must not go to Android's installer, or null when it may (board 1302).
     * The sha256 only says the file is the one the hub meant; this reads the file itself. A file
     * that is another app would be installed beside this one as a new app, and one signed with
     * another key is refused by Android with no reason anyone can follow ("App not installed").
     * Only what was read and differs refuses: a value Android could not read (null or empty)
     * leaves the call to Android's installer, so a good update is never stopped here.
     *
     * Signers are SHA-256 digests of the signing certificates: for this app, its signers and
     * their history; for the file, the same. A file signed with a newer key that rotated from
     * this app's key carries this app's key in its history, so it passes.
     */
    fun refuseInstall(
        filePackage: String?,
        fileCode: Long?,
        fileSigners: Set<String>,
        myPackage: String,
        wantCode: Int,
        mySigners: Set<String>,
    ): String? = when {
        filePackage != null && filePackage != myPackage ->
            "the update is a different app ($filePackage), so it was not installed"
        fileCode != null && fileCode != wantCode.toLong() ->
            "the update file is build $fileCode, not build $wantCode as the hub said, so it was not installed"
        fileSigners.isNotEmpty() && mySigners.isNotEmpty() && !fileSigners.containsAll(mySigners) ->
            "the update is signed with a different key than this app, so Android would refuse it. " +
                "Your hub may be handing out a test build of ΠAN instead of the public one"
        else -> null
    }
}
