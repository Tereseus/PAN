package dev.pan.app.ui.home

import android.content.Context
import android.content.Intent
import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File

/**
 * A file from one of his computers, shown under ΠAN's line (board 1297, hub smart-tools.js
 * computer_show): a picture as itself, anything else as a card that opens it. The file was downloaded
 * into cacheDir/shown/ when its 'show' note came (PanForegroundService).
 */
object ShownFiles {
    const val DIR = "shown"

    /** Pure: the file name kept on the phone, from the hub's id path and the file's own name. */
    fun keptName(path: String, name: String): String {
        val id = path.substringAfterLast('/').filter { it.isLetterOrDigit() }.take(40).ifEmpty { "file" }
        val ext = name.substringAfterLast('.', "").lowercase().filter { it.isLetterOrDigit() }.take(8)
        return if (ext.isEmpty()) id else "$id.$ext"
    }

    fun isImage(mime: String?) = mime?.startsWith("image/") == true
    fun isText(mime: String?) = mime != null && (mime.startsWith("text/") || mime == "application/json")

    /** Pure: the row's detail as (file path, mime), or null. */
    fun parse(detail: String?): Pair<String, String>? = runCatching {
        val j = JSONObject(detail ?: return null)
        j.getString("file") to j.optString("mime", "application/octet-stream")
    }.getOrNull()

    fun open(context: Context, file: File, mime: String) {
        runCatching {
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
            context.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK))
        }
    }
}

@Composable
fun ShownCard(name: String, detail: String?) {
    val context = LocalContext.current
    val parsed = remember(detail) { ShownFiles.parse(detail) }
    val file = remember(parsed) { parsed?.first?.let { File(it) } }
    val mime = parsed?.second
    val shape = RoundedCornerShape(14.dp)
    if (file == null || !file.exists()) {
        Text("$name (no longer on this phone)", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        return
    }
    if (ShownFiles.isImage(mime)) {
        val image by produceState<ImageBitmap?>(null, file) {
            value = withContext(Dispatchers.IO) {
                runCatching {
                    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                    BitmapFactory.decodeFile(file.path, bounds)
                    var sample = 1
                    while (bounds.outWidth / sample > 1600 || bounds.outHeight / sample > 1600) sample *= 2
                    BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = sample })?.asImageBitmap()
                }.getOrNull()
            }
        }
        val img = image
        if (img != null) {
            Image(img, contentDescription = name, contentScale = ContentScale.Fit,
                modifier = Modifier.widthIn(max = 360.dp).heightIn(max = 420.dp).clip(shape)
                    .clickable { ShownFiles.open(context, file, mime ?: "image/*") })
            return
        }
    }
    val preview by produceState<String?>(null, file) {
        value = if (ShownFiles.isText(mime)) withContext(Dispatchers.IO) { runCatching { file.bufferedReader().use { r -> CharArray(1500).let { b -> String(b, 0, maxOf(0, r.read(b))) } } }.getOrNull() } else null
    }
    Surface(shape = shape, color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.6f), modifier = Modifier.widthIn(max = 360.dp).fillMaxWidth()) {
        Column(Modifier.padding(horizontal = 14.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(name, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurface)
            preview?.takeIf { it.isNotBlank() }?.let {
                Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 12, overflow = TextOverflow.Ellipsis)
            }
            TextButton(onClick = { ShownFiles.open(context, file, mime ?: "*/*") }, modifier = Modifier.padding(0.dp)) { Text("Open") }
        }
    }
}
