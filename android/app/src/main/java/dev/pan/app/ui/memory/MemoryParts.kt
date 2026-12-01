package dev.pan.app.ui.memory

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

/** The three parts of the Memory tab (task 1093, the owner Nov 27): one drop down, like People's. */
enum class MemoryPart(val label: String) { MEMORY("Memory"), DIVIDEND("Data Dividend"), REPORTS("Reports") }

@Composable
internal fun MemoryPartPicker(part: MemoryPart, onPick: (MemoryPart) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        TextButton(onClick = { open = true }, contentPadding = PaddingValues(0.dp)) {
            Text(part.label, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.onSurface)
            Icon(Icons.Default.ArrowDropDown, contentDescription = "Choose what to show")
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            MemoryPart.entries.forEach { p ->
                DropdownMenuItem(text = { Text(p.label, fontWeight = if (p == part) FontWeight.SemiBold else FontWeight.Normal) },
                    onClick = { open = false; dev.pan.app.network.UseLog.used("memory", "part ${p.label}"); onPick(p) })
            }
        }
    }
}

@Composable
private fun Note(text: String) {
    Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp))
}

// ---- Data Dividend ------------------------------------------------------------------------------

// DividendPart, the questions with their two yeses and the totals, is in DividendReview.kt (Nov 28).
