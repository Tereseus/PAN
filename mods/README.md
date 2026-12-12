# ΠAN mods

Add-ons a person chooses to turn on. ΠAN itself is plain AGPL v3 (LICENSE); a mod is optional and
off until its owner turns it on in the app (Settings > Mods). Each mod is a folder here with a
`mod.json`: `id`, `name`, `about` (one plain paragraph), `switch` (the hub endpoint that holds its
on or off, GET and PUT `{ "on": true|false }`) and `ready` (false shows it as coming, with no switch).
The hub lists them at GET /api/v1/mods (service/src/routes/api.js).

## Writing a mod (for you, or for your own Claude)

A mod is a folder with one `mod.json`. It brings no code: ΠAN does not run a mod's own code. What a
mod is, today, is a rule for the smart model and the ΠAN tools it may use. Fields:

- `id`: lower case letters, digits and dashes; the folder's name.
- `name`, `about`: what the person sees in Settings > Mods. Plain words, one paragraph.
- `rule`: what the smart model should do while the mod is on, in plain words, up to 2,000 letters.
- `ready`: true when it may be switched on.
- `needs`: what it asks for. Nothing else is given.
  - `memory`: `none` (default), `own` (only notes it kept itself) or `allowed` (what the person allows
    for this mod). The person picks for each mod in Settings > Mods, and it starts at nothing. The
    mod gets the lower of the two.
  - `tools`: names of ΠAN's own smart model tools (service/src/smart-tools.js), for example
    `guide_read`. A name ΠAN does not have stops the switch.
  - `outside`: who or what outside the hub it talks to, in plain words, so the person can read it.
  - `voice`: true if it changes how ΠAN listens or speaks. Not possible yet: that needs a voice bench.
  - `money`: never. A mod that asks for money is refused, always.

## The gate

Turning a mod on (PUT /api/v1/mods/:id/switch) runs the gate first, every time; POST
/api/v1/mods/:id/check runs it without switching. It refuses a mod that does not say what it needs,
asks for something ΠAN does not give, asks for money, names a tool ΠAN does not have, changes the
voice path, brings code, or whose words the safety scan (guardian.js) marks suspicious or hostile.
With the safety scan off on the hub, nothing switches on. ΠAN's own mods (`builtin: true`, below)
are part of ΠAN's reviewed code and keep their own switches; they still say what they need.

Still to come (board 1133): the mod's rule and tools in the smart model's turn while it is on, its own
notes, and a bench of lines a mod brings to show it does what it says.

- `idea-catcher/`: the idea catcher (ideas.js).
- `data-dividend/`: the Data Dividend (dividend.js, Memory > Data Dividend). Its old licence
  addendum, taken out of LICENSE on Dec 9 2026 (board 1299), is kept in
  `ADDENDUM-WAS-IN-LICENSE.txt` for the Foundation's lawyer; it is not in force.
