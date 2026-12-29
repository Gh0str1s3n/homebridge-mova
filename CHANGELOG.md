# Changelog

## Unreleased

### Added

- **Log messages in English:** they follow the language setting of the plugin
  instead of always being German. With French they are in English

## 1.5.0-beta.0 - 2026-12-30

### Added

- **Several maps:** the rooms of every saved map are available in Apple Home.
  The plugin activates the right map before a start, and uses the map of the
  station when the vacuum is docked. Developed by @aRamadi in pull request #14,
  requested in issue #2
- **Presets with several maps:** a preset remembers the map of its rooms and
  activates it before the start. A preset of an earlier version is refused when
  its room numbers exist on more than one map; add its rooms again to fix it
- **MOVA P50 Pro Ultra** (`mova.vacuum.r2475h`) works without experimental model
  support. Confirmed by @aRamadi and @mibaxx in issue #8

### Upgrade notes

- With one map, room numbers, automations and presets stay as they are
- With rooms on several maps, automations that use single rooms must be set
  again, because the rooms get new numbers

### Known limitations

- Changing the map was tested on a docked P50 Pro Ultra. A cleaning on another
  floor has not been confirmed yet
- If MOVA keeps reporting the previous map after a change, the cleaning is not
  started

## 1.4.0 - 2026-12-29

### Added

- **Several robot vacuums:** every supported vacuum in the MOVA account is
  published with its own rooms, status, controls and room settings switch.
  Unverified models are included when experimental full access is enabled.
  Requested by @bubez81 in issue #1 and @catalinbulichi-dev in issue #12
- **Presets per vacuum:** with more than one vacuum, the settings page asks
  which one a preset belongs to
- **MOVA Z60 Ultra Roller Complete** (`mova.vacuum.r9540h`), **MOVA E30 Ultra**
  (`dreame.vacuum.r2427a`) and **MOVA E50 Pro Ultra** (`mova.vacuum.r6710a`)
  work without experimental model support. Confirmed by @catalinbulichi-dev in
  issue #12 and @DomeyS in issue #4
- **Room names in English and French:** standard room names follow the language
  setting of the plugin instead of always being German. Requested in issue #13
- Log messages name the vacuum when there is more than one

### Fixed

- A cleaning that is started while the cleaning mode is still being changed
  uses the new mode. It used the previous one before, for example vacuum and mop
  instead of vacuum only. Found through a report by @catalinbulichi-dev in
  issue #12
- A vacuum with two rooms of the same name is published. Matter rejects
  duplicate names, so they are numbered, for example "Bathroom" and
  "Bathroom 2". Reported by @catalinbulichi-dev in issue #12
- Rooms hidden in the MOVA app no longer appear in Apple Home. Reported in
  issue #13, with the solution by @DomeyS in issue #4

### Upgrade notes

- A vacuum that is already paired stays paired, and existing presets and
  switches are kept. Additional vacuums need to be paired once with their own
  Matter code
- With the language set to automatic, standard room names change from German to
  English for accounts outside Germany. Select German to keep them

### Known limitations

- Rooms are read from one map. Choosing between several maps or floors is not
  supported yet, see issue #2
- French room names and hidden rooms were only tested with simulated maps so far

## 1.3.1 - 2026-12-22

### Added

- **MOVA P10 Pro Ultra** (`mova.vacuum.r2491a`) works without experimental
  model support. Confirmed by its owners in issue #7
- **MOVA E30 Ultra** (`dreame.vacuum.r2427a`) is detected although it reports a
  Dreame identifier. Experimental; thanks to @DomeyS and @teamplayer82
- **MOVA E50 Pro Ultra** (`mova.vacuum.r6710a`) and two more identifiers of the
  **MOVA Z70 Ultra Roller Complete** (`r5766h`, `r5766q`) are recognized by
  name. Experimental; thanks to @DomeyS, @AMasterNewton and @thiroxx
- **English settings page:** the page now follows the language of the
  Homebridge UI, German or English. Thanks to @GuillaumeAllain for the first
  English version

### Known limitations

- On the P10 Pro Ultra, CleanGenius can override the cleaning mode chosen in
  Apple Home. Turn it off in the MOVAhome app if you notice this
- On the Z70 Ultra Roller Complete `r5766h`, the room list could not be read in
  the only report so far (issue #6)

## 1.3.0 - 2026-12-22

First stable release since 1.0.1. It also contains everything from the 1.1.0
alpha and 1.2.0 beta versions listed below.

### Added

- **Current room:** Apple Home shows the room the vacuum is cleaning
- **Progress:** rooms of a run are reported as waiting, being cleaned, done or
  skipped; Apple Home shows this as a ring around the pause button
- **Room settings switch:** a switch named "Raumeinstellungen" cleans every
  room the way it is configured in the MOVA app. It needs HAP enabled for the
  MOVA child bridge and its HomeKit code added to Apple Home once
- **Suction:** quiet and maximum suction for vacuuming and for vacuuming and
  mopping
- **Error reports:** Apple Home shows why the vacuum needs attention, such as
  stuck, jammed brush or wheel, full dust bag, or a water tank problem
- **Cleaning presets (experimental):** ordered rooms with their own suction,
  water and repeat count, started with a switch
- **Regional login and other MOVA models (experimental):** both are untested on
  real hardware outside EU/Germany and the E40 Ultra

### Changed

- Keep trying to reach the MOVA cloud when it is unavailable at startup;
  rejected logins are never repeated automatically
- Remember the last known rooms, so room selection survives a startup without a
  readable map
- Show filling the water tank and emptying the dust bin as separate states

### Fixed

- Start rooms with the suction level and water volume set on the vacuum instead
  of always sending the lowest values
- Keep a run active while the vacuum washes its mop, empties its dust bin or
  charges in between
- Report a run that waits for the water tank as paused instead of stopped

## 1.2.0-beta.2 - 2026-08-31

- Add configurable MOVA cloud region, account country and request language
- Apply regional settings to login, encrypted regional metadata, device
  discovery, commands and both saved/active map URL requests
- Preserve existing EU/Germany defaults; require an account country for other
  regions and reject unsupported configuration before making network requests
- Add allowlisted cloud-error diagnostics, including HTTP 401/403, login
  responses without a token, command errors and map-download failures, without
  exposing raw responses, credentials, account/device data or signed URLs
- Disable redirects for credential-bearing requests; never probe other regions
- Provide English configuration labels, Canadian account testing instructions
  and region/login fields in the model-support form
- Add mocked HTTP and platform tests for regional routing, privacy, bounded
  reauthentication and read-only diagnostics; no live hardware commands
- Canadian accounts and non-EU login flows remain unverified pending tester
  feedback; no additional models are promoted to tested support

## 1.2.0-beta.1 - 2026-08-26

- Add a sourced catalogue of known but unverified MOVA vacuum model variants
- Show the likely product name in the Homebridge log when a catalogue match is
  detected
- Keep every catalogue candidate disabled by default and behind the existing
  safe diagnostic and explicit experimental-access controls
- Add automated checks for duplicate identifiers and accidental overlap with
  the tested MOVA E40 Ultra models

## 1.2.0-beta.0 - 2026-08-25

- Detect previously unknown MOVA vacuum model identifiers
- Add a safe read-only diagnostic mode that sends no control commands and
  publishes no Matter accessory
- Generate a sanitized compatibility report without credentials, device IDs,
  custom device names or room names
- Add an explicit experimental full-access mode for community hardware tests
- Add a GitHub issue form for requesting and documenting support for a new
  MOVA model

## 1.0.1 - 2026-08-25

- Limit Apple Home to the three unambiguous main modes: Vacuum, Mop, and
  Vacuum and Mop
- Keep single-room and multi-room selection through Matter Service Area
- Remove Deep Clean and Automatic per-room cleaning from Apple Home
- Normalize previously active optional MOVA modes to Vacuum and Mop so Matter
  never reports an unsupported mode

## 1.0.1-beta.4 - 2026-08-25

- Present Vacuum, Mop, Vacuum and Mop, Deep Clean and Automatic per-room
  cleaning as five independent choices in Apple Home
- Remove the misleading Automatic checkmark below Vacuum and Mop
- Keep the selected mode synchronized with the cleaning mode reported by MOVA

## 1.0.1-beta.3 - 2026-08-25

- Keep Vacuum, Mop and Vacuum and Mop as the three persistent main modes
- Treat Automatic and Deep Clean as explicitly selected options for the next
  cleaning run instead of inheriting MOVA's stored option while idle
- Return Apple Home to neutral Vacuum and Mop after an optional cleaning run
  finishes or the vacuum is sent back to the station

## 1.1.0-alpha.1 - 2026-08-24

- Declare both HAP and Matter support so Homebridge enables HAP by default for
  the preset switches while retaining the external Matter vacuum

## 1.1.0-alpha.0 - 2026-08-24

- Add an experimental custom Homebridge configuration interface that loads
  the user's rooms directly from the MOVA account
- Add ordered cleaning presets with per-room suction level, water volume and
  repeat count
- Publish each configured preset as a momentary HAP switch for Apple Home,
  Siri, scenes and automations
- Keep the native Matter vacuum available alongside the optional preset
  switches
- Validate preset data and warn when a configured room no longer exists

## 1.0.1-beta.2 - 2026-08-24

- Let the vacuum apply its own saved per-room cleaning settings after it has
  confirmed customized cleaning mode
- Do not block room cleaning when the live map object is unavailable through
  the MOVA cloud

## 1.0.1-beta.1 - 2026-08-24

- Read individual room settings from the active MOVA map because saved map
  listings intentionally omit customized cleaning data
- Merge current cleaning settings with the stable room names and identifiers
  from the saved map

## 1.0.1-beta.0 - 2026-08-24

- Preserve the individual MOVA cleaning mode, suction level, water volume and
  repeat count for every room selected in Apple Home's Automatic mode
- Wait for the vacuum to confirm customized cleaning before a room run starts
- Prevent automatic room cleaning when the saved map lacks safe per-room mode
  data
- Add automated tests for MOVA map decoding and mixed room-cleaning plans

## 1.0.0 - 2026-08-23

- First stable release
- Native Matter robotic vacuum support for Apple Home
- Homebridge platform registration for Matter-compatible child bridges
- External-only Matter publication with HAP disabled
- Start, pause, resume and return-to-dock commands
- Live operating state and battery updates
- Vacuum, mop, combined and sequential cleaning modes
- Single-room and multi-room selection from the saved MOVA map
- Support for MOVA E40 Ultra models `mova.vacuum.r9504a` and
  `mova.vacuum.r5732a`
