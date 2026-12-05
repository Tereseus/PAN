package dev.pan.app.ui.home

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp

/**
 * The screen report (hub screen-report.js, board 1230, app 0.5.104): the full details of a reply, in
 * the markdown the smart model wrote, as a card under ΠAN's spoken line. Only what the model uses:
 * headings, bullet and numbered lists, tables, bold, and plain lines.
 */
object ReportMarkdown {
    sealed class Block {
        data class Heading(val text: String, val level: Int) : Block()
        data class Item(val text: String, val mark: String, val depth: Int) : Block()
        data class Table(val rows: List<List<String>>) : Block()
        data class Line(val text: String) : Block()
        object Gap : Block()
    }

    private val heading = Regex("^(#{1,6})\\s+(.*)$")
    private val bullet = Regex("^(\\s*)[-*+]\\s+(.*)$")
    private val numbered = Regex("^(\\s*)(\\d+)[.)]\\s+(.*)$")
    private val tableSep = Regex("^\\s*\\|?\\s*:?-{2,}:?\\s*(\\|\\s*:?-{2,}:?\\s*)*\\|?\\s*$")

    private fun cells(line: String): List<String> =
        line.trim().removePrefix("|").removeSuffix("|").split("|").map { it.trim() }

    /** Pure: the markdown as blocks, in order. */
    fun parse(md: String): List<Block> {
        val out = mutableListOf<Block>()
        val lines = md.replace("\r", "").split("\n")
        var i = 0
        while (i < lines.size) {
            val raw = lines[i]
            val t = raw.trim()
            when {
                t.isEmpty() -> { if (out.isNotEmpty() && out.last() !is Block.Gap) out.add(Block.Gap) }
                t.startsWith("```") -> {}
                t.startsWith("|") -> {
                    val rows = mutableListOf<List<String>>()
                    while (i < lines.size && lines[i].trim().startsWith("|")) {
                        if (!tableSep.matches(lines[i])) rows.add(cells(lines[i]))
                        i++
                    }
                    if (rows.isNotEmpty()) out.add(Block.Table(rows))
                    continue
                }
                heading.matches(t) -> heading.find(t)!!.let { m -> out.add(Block.Heading(m.groupValues[2].trim(), m.groupValues[1].length)) }
                numbered.matches(raw) -> numbered.find(raw)!!.let { m -> out.add(Block.Item(m.groupValues[3], m.groupValues[2] + ".", m.groupValues[1].length / 2)) }
                bullet.matches(raw) -> bullet.find(raw)!!.let { m -> out.add(Block.Item(m.groupValues[2], "•", m.groupValues[1].length / 2)) }
                else -> out.add(Block.Line(t))
            }
            i++
        }
        while (out.lastOrNull() is Block.Gap) out.removeAt(out.size - 1)
        return out
    }

    /** Pure: **bold** and __bold__ as bold, *x* and _x_ as plain, `code` as plain. */
    fun inline(text: String): AnnotatedString = buildAnnotatedString {
        val bold = Regex("\\*\\*(.+?)\\*\\*|__(.+?)__")
        var at = 0
        for (m in bold.findAll(text)) {
            append(plain(text.substring(at, m.range.first)))
            withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append(plain(m.groupValues[1].ifEmpty { m.groupValues[2] })) }
            at = m.range.last + 1
        }
        append(plain(text.substring(at)))
    }

    private fun plain(s: String) = s.replace(Regex("(?<![\\w*])[*_](\\S.*?)[*_](?![\\w*])"), "$1").replace("`", "")
}

@Composable
fun ReportCard(md: String) {
    val blocks = remember(md) { ReportMarkdown.parse(md) }
    Surface(
        shape = RoundedCornerShape(14.dp),
        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.6f),
        modifier = Modifier.widthIn(max = 360.dp).fillMaxWidth()
    ) {
        Column(Modifier.padding(horizontal = 14.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            for (b in blocks) when (b) {
                is ReportMarkdown.Block.Heading -> Text(ReportMarkdown.inline(b.text),
                    style = if (b.level <= 2) MaterialTheme.typography.titleMedium else MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.padding(top = 2.dp))
                is ReportMarkdown.Block.Item -> Row(Modifier.padding(start = (b.depth * 14).dp)) {
                    Text(b.mark, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.width(if (b.mark == "•") 14.dp else 22.dp))
                    Text(ReportMarkdown.inline(b.text), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurface)
                }
                is ReportMarkdown.Block.Table -> ReportTable(b.rows)
                is ReportMarkdown.Block.Line -> Text(ReportMarkdown.inline(b.text), style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurface)
                ReportMarkdown.Block.Gap -> Text("", style = MaterialTheme.typography.labelSmall)
            }
        }
    }
}

/** A table: the first row bold, wide tables scroll sideways. */
@Composable
private fun ReportTable(rows: List<List<String>>) {
    val cols = rows.maxOf { it.size }
    Column(Modifier.horizontalScroll(rememberScrollState()).padding(vertical = 2.dp)) {
        rows.forEachIndexed { r, row ->
            Row {
                for (c in 0 until cols) {
                    val cell = row.getOrElse(c) { "" }
                    Text(if (r == 0) AnnotatedString(cell.replace("**", "")) else ReportMarkdown.inline(cell),
                        style = MaterialTheme.typography.bodySmall,
                        fontWeight = if (r == 0) FontWeight.SemiBold else null,
                        color = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier.widthIn(min = 64.dp, max = 160.dp).padding(end = 12.dp, top = 2.dp, bottom = 2.dp))
                }
            }
            if (r == 0) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        }
    }
}
