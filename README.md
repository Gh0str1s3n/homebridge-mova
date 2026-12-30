# Homebridge MOVA

[![verified-by-homebridge](https://img.shields.io/badge/homebridge-verified-blueviolet?color=%23491F59&style=for-the-badge&logoColor=%23FFFFFF&logo=homebridge)](https://github.com/homebridge/homebridge/wiki/Verified-Plugins)

Homebridge plugin for exposing a supported MOVA robot vacuum to Apple Home as
a native Matter robotic vacuum cleaner.

> [!IMPORTANT]
> This is an early, community-maintained release. It is not affiliated with or
> endorsed by MOVA. The MOVA cloud interface may change without notice.

## Supported devices

The plugin has been developed and tested with the **MOVA E40 Ultra** using the
device models `mova.vacuum.r9504a` and `mova.vacuum.r5732a`.

The **MOVA P10 Pro Ultra** (`mova.vacuum.r2491a`) is enabled as well. Its owners
confirmed status, all controls, cleaning modes and room selection in
[issue #7](https://github.com/Gh0str1s3n/homebridge-mova/issues/7); the plugin
author does not own this model.

These models are enabled as well, because their owners confirmed them:

- **MOVA Z60 Ultra Roller Complete** (`mova.vacuum.r9540h`) in
  [issue #12](https://github.com/Gh0str1s3n/homebridge-mova/issues/12)
- **MOVA E30 Ultra** (`dreame.vacuum.r2427a`) and **MOVA E50 Pro Ultra**
  (`mova.vacuum.r6710a`) in
  [issue #4](https://github.com/Gh0str1s3n/homebridge-mova/issues/4)
- **MOVA P50 Pro Ultra** (`mova.vacuum.r2475h`) in
  [issue #8](https://github.com/Gh0str1s3n/homebridge-mova/issues/8)

If a vacuum ignores the cleaning mode chosen in Apple Home, turn off CleanGenius
in the MOVAhome app, because CleanGenius selects the cleaning mode itself.

Other MOVA models are detected but remain disabled by default until
their commands have been confirmed with real hardware. See
[Testing another MOVA model](#testing-another-mova-model) to help add one.

### Known unverified candidates

The following product names and model identifiers are known from community
device catalogues, but **have not been tested with this Homebridge plugin**.
Being listed here does not enable a model or claim compatibility.

| Product | Known model identifiers |
| --- | --- |
| MOVA P50 Pro Ultra | `r2475a`, `r2475t`, `r9416d`, `r2587a` |
| MOVA P50 Ultra | `r2519a` |
| MOVA P50s Ultra | `r9427h` |
| MOVA P50 Standard | `r9416`, `r94745`, `r94165` |
| MOVA P50 Pro | `r9474` |
| MOVA P10 Ultra | `r2462a` |
| MOVA P10 Pro Ultra Gen 2 | `r5730c` |
| MOVA P20 Ultra | `r2432b` |
| MOVA P60 | `r9427`, `r9427x`, `r5747`, `r5730` |
| MOVA P60 Pro | `r9482`, `r2535` |
| MOVA P70 Pro Ultra | `r590q`, `r5770`, `r5977a`, `r5977f`, `r5977g`, `r5977h` |
| MOVA V50 Ultra | `r2525a`, `r2525e`, `r2525h` |
| MOVA V50 Ultra Complete | `r2582a`, `r2582c`, `r2582h`, `r2582k` |
| MOVA V60 MOBIUS | `r2599` |
| MOVA Z50 Ultra | `r2430a`, `r2430u` |
| MOVA Z60 Pro | `r9473`, `r2561` |
| MOVA Z60 Ultra Roller Complete | `r9540a`, `r9540k`, `r9540n`, `r9540u` |
| MOVA Z70 Pro | `r5766` |
| MOVA Z70 Ultra Roller Complete | `r5765h`, `r5766h`, `r5766q` |
| MOVA S70 Roller | `r5769a`, `r5769f`, `r5769g`, `r5769h`, `r5769q`, `r5769t` |
| MOVA S70 Ultra Roller | `r5770a`, `r5770g`, `r5770h`, `r5770t`, `r590qf` |
| MOVA E20s Pro | `r2569c` |
| MOVA E30 Pro | `r2533h` |
| MOVA E30 Pro Ultra | `r95046` |

Models without a public identifier are intentionally omitted. Candidate data
is adapted from the MIT-licensed
[F1nn-T/dreame-ha community catalogue](https://github.com/F1nn-T/dreame-ha).

## Features

- Native Matter robotic vacuum cleaner in Apple Home
- Several robot vacuums in one MOVA account, each with its own rooms
- Start cleaning, pause, resume and return to the dock
- Live operational and battery status
- Current room while cleaning, usually 10 to 30 seconds behind
- Error reports when the vacuum is stuck, jammed or needs a tank or dust bag
- Automatic reconnection when the MOVA cloud is unavailable at startup
- Vacuum, mop, and vacuum and mop, the first and last also with quiet or maximum
  suction
- Switch for the settings saved for every room in the MOVA app
- Progress of the selected rooms, shown in Apple Home as a ring
- Selection of one or multiple rooms from the saved MOVA map
- Experimental ordered cleaning presets with per-room power, water and repeat
  settings

## Requirements

- Homebridge 2.0 or later with Matter support
- Node.js 22 or later
- A supported MOVA vacuum connected to a MOVAhome account
- An active internet connection to the MOVA cloud

## Installation

Install **Homebridge MOVA** from the Homebridge UI, or install it from npm:

```shell
npm install -g homebridge-mova
```

## Configuration

Use the Homebridge plugin settings and enter:

- **Name:** the name of the integration in Homebridge
- **MOVA email address:** the address used by the MOVAhome app
- **MOVA password:** the password for the MOVAhome account
- **MOVA cloud region:** the cloud used by the account; defaults to `eu`
- **MOVA account country:** the two-letter country code used in MOVAhome;
  required for non-EU regions, defaults to `DE` only when omitted in EU
- **Language of cloud requests, room names and logs:** `auto`, `en`, `de` or `fr`.
  Rooms with a standard name from the MOVA app appear in this language in Apple
  Home. Names you typed yourself stay as they are. `auto` means German for
  EU/Germany and English otherwise. Log messages are available in German and
  English; French uses the English ones
- **Unknown MOVA model support:** leave disabled for tested devices; use the
  read-only diagnostic mode when helping to add a new model

Equivalent configuration:

```json
{
  "platform": "MovaVacuum",
  "name": "MOVA",
  "username": "your-mova-email@example.com",
  "password": "your-mova-password"
}
```

Run the plugin as a child bridge. Without cleaning presets, the recommended
setup is **Matter externals-only mode** with HAP disabled. In the stored bridge
configuration, `matter.enabled` is `false`, `matter.externalsOnly` is `true`
and `hap.enabled` is `false`. For presets or the room settings switch, keep
Matter in externals-only mode but enable HAP so Homebridge can publish their
switches.

Restart Homebridge after saving the configuration. Homebridge publishes the
vacuum as a separate external Matter accessory. Open the plugin actions and
select **External Accessories** to display the vacuum's Matter QR code. Add the
code labelled with the vacuum's name to Apple Home rather than a generic
child-bridge code.

Homebridge may display **Matter not enabled** for the MOVA child bridge in this
configuration. This is expected: the child bridge's own Matter node is disabled,
while the external Matter vacuum remains active.

### Several robot vacuums

Every supported vacuum in the MOVA account is published as its own Matter
accessory. Unverified models are included when **Unknown MOVA model support**
is set to full access. A vacuum that is already paired stays paired. To add
another one, open **External Accessories**, find the code labelled with its
name and scan it in Apple Home. Each vacuum has its own code.

With more than one vacuum, the room settings switches carry the name of their
vacuum, and so do the related log messages. A switch that already exists keeps
its name.

### Regional login

Existing configurations without regional options retain the working EU/Germany
defaults. Select the region and country belonging to your **MOVAhome account**,
not the location of the Homebridge host. Use the same credentials that work in
MOVAhome; a Dreame account or a social-login-only account may use a different
authentication flow.

Available cloud identifiers are `eu`, `us`, `sg`, `cn` and `ru`. These choices
come from community implementations; **the plugin author has only
tested EU/Germany**. Owners reported working setups with the US cloud and the
account countries `US` and `CA`. Other regions, country combinations and authentication flows
remain experimental. Region selection alone does not verify a robot model.

For a Canadian account, the proposed starting configuration for testing is
**US cloud (`us`), account country `CA`, language `en`**:

```json
{
  "platform": "MovaVacuum",
  "name": "MOVA",
  "username": "your-mova-email@example.com",
  "password": "your-mova-password",
  "region": "us",
  "country": "CA",
  "language": "en",
  "experimentalModelSupport": "diagnostic"
}
```

This is a test configuration, **not confirmation that Canadian accounts or the
V50 are compatible**. Keep an unverified model in diagnostic mode first.
Restart the MOVA child bridge after saving. Do not move your account to another
country in the MOVAhome app or reset/re-pair your robot to test this setting.

The selected region is used consistently for login, device discovery, device
requests and map URL requests. The country and language are also applied to
the login form and encrypted regional header. `auto` preserves the historical
EU/DE combination (German request language, English regional-header language);
other account combinations use English. An explicit `en`, `de` or `fr` uses
that language in both places. The settings page follows the Homebridge UI
language (German or English). Log messages are German when the plugin language
is German, and English otherwise.

There is no automatic search across regions and no automatic retry of a failed
login. An authenticated API request rejected with HTTP 401/403 may trigger one
re-login and one request retry on the **same** server, as before. Login and
authenticated API requests do not follow redirects carrying credentials.

### Updating from 0.1.0

Version 1.0.0 changes the Homebridge registration from an accessory plugin to a
platform plugin so Matter can run inside a child bridge. Remove the old
`"accessory": "MovaVacuum"` configuration before installing the update, then
create the MOVA configuration again through the Homebridge UI. Do not copy an
old password from logs or support messages; enter the current password directly
in the protected password field.

Never include your MOVA password, Matter pairing code or complete Homebridge
configuration in an issue or support request.

## Testing another MOVA model

If the account contains an unverified `mova.vacuum.*` model, the plugin logs
its model identifier and a link to the new-model request form. For a known
candidate, it also logs the matching product name. Unverified models are never
enabled automatically.

Start with **Safe diagnostic mode**. It reads the model's existing status and
room count but sends no control commands and publishes no Matter accessory.
The resulting sanitized report contains no MOVA credentials, account details,
device identifier, custom device name or room names.

Attach that report to a
[new MOVA model request](https://github.com/Gh0str1s3n/homebridge-mova/issues/new?template=new-mova-model.yml).
Only use **Experimental full access** when you understand that the model's
commands have not been verified by the plugin author. Test start, pause,
resume, return to dock and each cleaning mode one at a time before requesting
that the model be added to the tested list.

## Room selection

When a saved MOVA map is available, its rooms are exposed through Matter's
Service Area feature. Rooms hidden in the MOVA app are left out. Room changes in
the MOVA app appear after a restart of the child bridge. Select one or more rooms in Apple Home before starting
the vacuum. Starting without a room selection performs a complete cleaning.

Apple Home displays **Vacuum**, **Mop**, and **Vacuum and Mop**. The selected
mode is applied uniformly to every selected room.

Vacuum, and vacuum and mop, can also be set to quiet or maximum suction.
Apple Home shows the regular setting as **Automatic**. It uses the suction level
last set on the vacuum.

### Several maps

With more than one saved map, for example one for each floor, the rooms of all
maps are available. Rooms with the same name on different maps show the name of
their map, for example "Bathroom (Ground Floor)". Maps can be named in the MOVA
app.

- Select rooms of one map at a time. A selection across maps is refused.
- Before every start, the plugin activates the map of the selected rooms, even if
  it already seems to be active. Rooms are not cleaned if that fails. The vacuum
  must be carried to the other floor by hand.
- In its station, the vacuum cleans the floor of the station, whatever map is
  active in the MOVA app. Rooms of another floor are refused until it has been
  carried there.
- Away from its station, starting without a room selection cleans the map that is
  active in the MOVA app. Select a room to be sure that the right map is used.
- A preset contains rooms of one map and activates it before the start. The
  settings page loads the rooms of the active map. To add a preset for another
  one, change the map in the MOVA app and load the rooms again.
- A preset of an earlier version does not know its map. If its room numbers exist
  on more than one map, it is refused. Remove its rooms and add them again.
- Automations that use single rooms must be set again when a second map is
  added, because the rooms get new numbers.

### Room settings switch

The **Raumeinstellungen** (room settings) switch cleans every room the way it
is configured in the MOVA app, for example one room vacuumed only and the next
one mopped as well. To add it:

1. Open **Bridge Settings** of the plugin in Homebridge, enable HAP, save and
   restart the child bridge.
2. Scan the HomeKit code shown there with Apple Home. This is a second code; the
   vacuum itself stays paired.

Turn the switch on, select the rooms and start the vacuum. The mode shown for
the vacuum does not matter then and can change from room to room. Choosing
another mode afterwards turns the switch off again, except when a scene sets
both together. Changes made in the MOVA app are taken over.

If Homebridge shows the bridge as paired although it is not in Apple Home, reset
the pairing of that child bridge first.

## Experimental cleaning presets

The plugin offers optional cleaning presets. Open the plugin settings,
load the rooms from the MOVA account and create one or more presets. Rooms can
be moved up or down to define their cleaning order. The command also encodes
a suction level, water volume and repeat count for every room. This is an alpha
feature because the MOVA firmware may apply some of those values globally.

With several vacuums, choose the vacuum for each preset. Changing it clears the
rooms of the preset, because room numbers differ between vacuums. Presets
created with earlier versions belong to the vacuum that version published.

The preset's **individual MOVA room settings** mode retains the cleaning type
saved for each room in the MOVA app. The other preset modes intentionally use
one cleaning type for every room in that preset.

Preset buttons are HAP accessories, while the vacuum itself remains a native
Matter accessory. Enable HAP for the MOVA child bridge and pair its HomeKit
code in addition to the vacuum's Matter code. Each preset then appears as a
separate momentary switch in Apple Home and can be used with Siri, scenes and
automations.

This interface is experimental. Confirm the room order and cleaning settings
with a short supervised run before using a new preset unattended.

## Troubleshooting

If the vacuum does not appear, check the Homebridge log for the MOVA cloud
connection, the selected device model and Matter publication. The Homebridge
host and the Apple Home hub must be reachable on the same local network for
Matter commissioning.

When reporting a problem, include the Homebridge version, Node.js version,
MOVA model identifier and relevant sanitized log lines.

### Login fails with HTTP 401/403

First check that the account signs in successfully in MOVAhome, then check
the plugin's account region and country. A 401 is not proof of a wrong password:
an incorrect region or an unsupported region-specific authentication flow can
also be responsible. Stop retrying if MOVA reports an attempt limit or lockout.

Cloud failures include a compact `MOVA cloud diagnostic:` JSON object with
the operation, configured region/country/language, HTTP status or known network
error code, and a restricted subset of API error fields. For example:

```json
{
  "operation": "login",
  "region": "us",
  "country": "CA",
  "language": "en",
  "rlcLanguage": "en",
  "httpStatus": 401,
  "networkCode": "ERR_BAD_REQUEST",
  "api": {
    "error": "invalid_user",
    "error_description": "username or password error"
  }
}
```

This is an illustrative example, not a real account report. The diagnostic
keeps only numeric/recognized error codes, recognized generic error messages,
bounded attempt counters and a success flag. Unknown text is replaced with
`[redacted]`; arbitrary response fields and nested objects are omitted. Raw
Axios errors, request bodies/headers, tokens and signed map URLs are not logged.
Errors returned with HTTP 200 but without an access token are handled too.

If login still fails, share **only this diagnostic object**, your plugin
version and selected account settings in a support request. Check it before
posting. Do not share the full log or raw MOVA response: normal operation can
log device/room names and Homebridge itself can log pairing codes. A cloud
diagnostic is available even when login fails before model discovery.

## Privacy

The configured credentials are used by the plugin to sign in to the MOVA
cloud. The plugin author does not operate an intermediary service and does not
collect analytics or account data.

Cloud-error diagnostics are logged locally by Homebridge and are not sent to
the plugin author automatically. They deliberately include your configured
country and region, but no account credentials or device identifiers.

## Credits

Regional cloud identifiers are based on the
[F1nn-T/dreame-ha MOVA configuration flow](https://github.com/F1nn-T/dreame-ha/blob/main/custom_components/dreame_mower/config_flow.py).
The US MOVA endpoint is also documented in this
[independent MOVA P10 protocol analysis](https://canitrustthat.com/teardowns/reverse-engineering-mova-p10-vacuum/).
These sources inform experimental routing, not a compatibility guarantee.

The unverified model candidate catalogue is based on community research from
[F1nn-T/dreame-ha](https://github.com/F1nn-T/dreame-ha). No compatibility is
inferred from that list; every model still requires safe testing with this
plugin before it can join the supported-device list.

## Support

This plugin is free and developed in my spare time. If it is useful to you, you
can [buy me a coffee on Ko-fi](https://ko-fi.com/gh0str1s3n). This is entirely
voluntary: all features and support stay the same for everyone.

## License

[MIT](LICENSE)
