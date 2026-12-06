package dev.pan.app.ui.settings

// The smart model is picked in the model picker at the top of Settings > Models (ModelPicker.kt,
// Dec 6). The list that was here (SmartModelSection, with the "Find another model" search) was not
// on any screen, which is why the search could not be found; it is gone.

/** The scrub levels (service/src/scrub-level.js) and what each one says. */
val SCRUB_CHOICES = listOf(
    "full" to "Everything: names, places, numbers, emails and addresses (recommended)",
    "names" to "Only the names of your people and places",
    "off" to "Nothing",
)
