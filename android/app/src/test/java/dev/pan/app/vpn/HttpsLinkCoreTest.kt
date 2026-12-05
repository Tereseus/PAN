package dev.pan.app.vpn

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.URL
import java.nio.file.Files
import java.security.KeyStore
import java.security.PrivateKey
import java.security.cert.X509Certificate

/**
 * The app's HTTPS link (HttpsLinkCore) against a real hub (pan-link/tls.go). The parsing tests
 * always run. The hub test runs with PAN_LINK_EXE pointing at a pan-link build: it starts a hub
 * on loopback with spare ports, pairs over HTTPS with a code, and sends requests through the
 * local port. Everything runs on 127.0.0.1.
 */
class HttpsLinkCoreTest {

    private val pin = "A".repeat(43)
    private val code = "pan://pair?v=1&h=x&g=192.0.2.1&k=c2VjcmV0&a=192.0.2.2" +
        "&e=198.51.100.5%3A41720%2C%5B2001%3Adb8%3A%3A5%5D%3A41720%2C198.51.100.5%3A41720&x=9999999999&n=Hub&tc=$pin&tp=41721"

    @Test fun readsTheHttpsPartOfACode() {
        val c = HttpsLinkCore.parseCode(code)
        assertEquals(pin, c.hubPin)
        assertEquals(41721, c.port)
        assertEquals("Hub", c.hubName)
        assertEquals("c2VjcmV0", c.secret)
    }

    @Test fun refusesACodeWithoutTheHttpsLink() {
        try {
            HttpsLinkCore.parseCode(code.substringBefore("&tc="))
            fail("a code with no https link was taken")
        } catch (e: IllegalArgumentException) {
            assertTrue(e.message!!.contains("without the HTTPS link"))
        }
    }

    @Test fun triesIPv6FirstEachAddressOnce() {
        val a = HttpsLinkCore.addrs(HttpsLinkCore.parseCode(code).endpoints, 41721)
        assertEquals(listOf("2001:db8:0:0:0:0:0:5", "198.51.100.5"), a.map { it.address.hostAddress })
        assertTrue(a.all { it.port == 41721 })
        assertEquals("internet", HttpsLinkCore.pathOf(a[0]))
        assertEquals("internet", HttpsLinkCore.pathOf(a[1]))
        val home = java.net.InetAddress.getByAddress(byteArrayOf(10, 0, 0, 5))
        assertEquals("local", HttpsLinkCore.pathOf(InetSocketAddress(home, 41721)))
    }

    private fun freePort() = ServerSocket(0).use { it.localPort }

    /** A key and self-signed certificate made by keytool (the phone uses the Keystore's). */
    private fun deviceKey(dir: File, name: String): Pair<PrivateKey, X509Certificate> {
        val exe = File(System.getProperty("java.home"), "bin/keytool" + if (File.separatorChar == '\\') ".exe" else "")
        val ks = File(dir, "$name.p12")
        val p = ProcessBuilder(exe.path, "-genkeypair", "-alias", "pan", "-keyalg", "EC", "-groupname", "secp256r1",
            "-dname", "CN=pan-link device", "-validity", "3650", "-storetype", "PKCS12",
            "-keystore", ks.path, "-storepass", "testpass", "-keypass", "testpass")
            .redirectErrorStream(true).start()
        p.inputStream.readBytes()
        assertEquals(0, p.waitFor())
        val store = KeyStore.getInstance("PKCS12").apply { ks.inputStream().use { load(it, "testpass".toCharArray()) } }
        return store.getKey("pan", "testpass".toCharArray()) as PrivateKey to store.getCertificate("pan") as X509Certificate
    }

    @Test fun pairsAndCarriesRequestsThroughARealHub() {
        val exe = System.getenv("PAN_LINK_EXE").orEmpty()
        assumeTrue("set PAN_LINK_EXE to a pan-link build to run this", exe.isNotEmpty() && File(exe).exists())
        val dir = Files.createTempDirectory("pan-https").toFile()
        // A stand-in for PAN: answers what the hub told it about the caller.
        val backend = ServerSocket(0, 50, java.net.InetAddress.getByName("127.0.0.1"))
        Thread {
            while (!backend.isClosed) {
                val c = try { backend.accept() } catch (_: Exception) { break }
                Thread {
                    c.use {
                        val r = c.getInputStream().bufferedReader()
                        val first = r.readLine() ?: return@use
                        val h = HashMap<String, String>()
                        while (true) {
                            val l = r.readLine() ?: break
                            if (l.isEmpty()) break
                            h[l.substringBefore(':').trim().lowercase()] = l.substringAfter(':').trim()
                        }
                        val b = listOf(h["x-pan-device"], h["x-pan-device-name"],
                            if (h["x-pan-link-secret"].isNullOrEmpty()) "no secret" else "secret ok",
                            first.split(" ")[1]).joinToString("|").toByteArray()
                        c.getOutputStream().write(("HTTP/1.1 200 OK\r\nContent-Length: ${b.size}\r\nConnection: close\r\n\r\n").toByteArray() + b)
                    }
                }.start()
            }
        }.apply { isDaemon = true }.start()
        val admin = freePort()
        val tls = freePort()
        val hub = ProcessBuilder(exe, "hub", "--data", File(dir, "hub").path, "--port", freePort().toString(),
            "--bind", "127.0.0.1", "--backend", "http://127.0.0.1:${backend.localPort}",
            "--admin", "127.0.0.1:$admin", "--tls-port", tls.toString(),
            "--address-record=false", "--meet=false", "--name", "Test hub")
            .redirectErrorStream(true).redirectOutput(File(dir, "hub.log")).start()
        try {
            var text = ""
            for (i in 0 until 50) {
                val p = ProcessBuilder(exe, "code", "--data", File(dir, "hub").path, "--admin", "127.0.0.1:$admin", "--name", "Phone")
                    .redirectError(File(dir, "code.log")).start()
                text = String(p.inputStream.readBytes()).trim()
                if (p.waitFor() == 0 && text.startsWith("pan://")) break
                Thread.sleep(200)
            }
            val c = HttpsLinkCore.parseCode(text)
            val (key, cert) = deviceKey(dir, "phone")
            val t0 = System.nanoTime()
            val st = HttpsLinkCore.pair(c, HttpsLinkCore.context(key, arrayOf(cert), c.hubPin), "Phone")
            val pairMs = (System.nanoTime() - t0) / 1e6
            val id = st.getString("device_id")

            val proxy = HttpsLinkCore.Proxy(
                ctx = { HttpsLinkCore.context(key, arrayOf(cert), c.hubPin) },
                addrs = { HttpsLinkCore.addrs(c.endpoints, c.port) })
            val port = proxy.start()
            fun get(path: String): Pair<Int, String> {
                val u = URL("http://127.0.0.1:$port$path").openConnection() as HttpURLConnection
                u.setRequestProperty("X-PAN-Device", "owner-laptop") // forged: the hub replaces it
                u.setRequestProperty("Connection", "close")
                val s = u.responseCode
                return s to ((if (s < 400) u.inputStream else u.errorStream)?.bufferedReader()?.readText() ?: "")
            }
            assertEquals(200 to "$id|Phone|secret ok|/health", get("/health"))
            assertTrue(proxy.ping())

            val times = (1..30).map { val t = System.nanoTime(); get("/x"); (System.nanoTime() - t) / 1e6 }.sorted()
            println("https link from the app's code: pairing %.1f ms, fresh request p50 %.2f ms, max %.2f ms"
                .format(pairMs, times[times.size / 2], times.last()))

            // The same code again pairs nothing.
            val (k2, c2) = deviceKey(dir, "thief")
            try {
                HttpsLinkCore.pair(c, HttpsLinkCore.context(k2, arrayOf(c2), c.hubPin), "thief")
                fail("a used code worked twice")
            } catch (_: IllegalStateException) {}

            // A device the hub never paired gets nothing from PAN.
            val stranger = HttpsLinkCore.Proxy(
                ctx = { HttpsLinkCore.context(k2, arrayOf(c2), c.hubPin) },
                addrs = { HttpsLinkCore.addrs(c.endpoints, c.port) })
            val sp = stranger.start()
            val u = URL("http://127.0.0.1:$sp/health").openConnection() as HttpURLConnection
            assertEquals(403, u.responseCode)
            stranger.stop()

            // A hub with another certificate: the phone will not talk to it.
            try {
                HttpsLinkCore.dial(HttpsLinkCore.context(key, arrayOf(cert), "B".repeat(43)), HttpsLinkCore.addrs(c.endpoints, c.port))
                fail("connected to a hub with the wrong pin")
            } catch (_: java.io.IOException) {}
            proxy.stop()
        } finally {
            hub.destroy()
            backend.close()
            dir.deleteRecursively()
        }
    }
}
