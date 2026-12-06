package dev.pan.app.ui.settings

import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable

/**
 * The ΠAN page's models (board 1222, redone Dec 6): only the three cards (TierCards.kt). Every model
 * is seen and picked on them: the smart model's search on its back, the hub's jobs and a search for
 * downloads on the hub's back, this phone's hearing, voice and interpreting on the phone's back. The
 * owner, Dec 6: a search box above the cards, a developer list of every hub model, a machines list
 * that never loaded, and a voice picker on its own were the same things again, all mixed up. Your
 * machines stay below (MachinesCard). What goes to the smart model is the dropdown at the top of Privacy.
 */
@Composable
internal fun ModelsPage(viewModel: SettingsViewModel, snackbar: SnackbarHostState) {
    TierCards(viewModel, snackbar)
}
