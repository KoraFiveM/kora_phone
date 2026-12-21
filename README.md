# kora_phone

**Three handsets. One connected city.**

A FiveM phone system with distinct Standard, Flip and Fold interfaces, physical handset identities, removable SIMs and cloud recovery. Built by Stevie for the Kora framework.

## Meet the handsets

| Handset | Inventory item | Experience |
|---|---|---|
| **Orchard One** | `phone_standard` | Kora OS styling, monochrome icons, dot-matrix clock, dark and light appearances. |
| **Circuit Flip** | `phone_flip` | A tall inner display and a closed cover screen for the clock, notifications, voice calls, local music controls and camera preview. |
| **Atlas Fold** | `phone_fold` | A complete outer phone that unfolds into larger app layouts, including conversations beside the selected chat and expanded Settings. |

Each handset has its own visual identity, with coordinated colors across the launcher, apps and Settings. Legacy `phone` items are treated as the Standard model.

<p align="center"><em>Browser previews using demonstration data.</em></p>

| Orchard One | Circuit Flip | Atlas Fold |
|:---:|:---:|:---:|
| <img src=".workspace/docs/images/readme-orchard-one.png" alt="Orchard One dark home screen with dot-matrix clock" width="180"> | <img src=".workspace/docs/images/readme-circuit-flip.png" alt="Circuit Flip open home screen in Lilac" width="180"> | <img src=".workspace/docs/images/readme-atlas-fold.png" alt="Atlas Fold expanded home screen in Midnight" width="350"> |

<details>
<summary>Flip cover and expanded conversations</summary>

| Circuit Flip · closed | Atlas Fold · Messages |
|:---:|:---:|
| <img src=".workspace/docs/images/readme-circuit-cover.png" alt="Closed Circuit Flip with clock, notifications and quick controls" width="240"> | <img src=".workspace/docs/images/readme-atlas-messages.png" alt="Atlas Fold showing conversations beside an open message thread" width="400"> |

</details>

## What's included

- **Calls and video:** kora_voice audio, accepted WebRTC video upgrades, in-game selfie/rear cameras and hang-up. Muting a call is not supported because kora_voice has no call-only mute.
- **Everyday apps:** Contacts, Messages with photo attachments, Camera, Gallery, plus Notes, Weather, Calculator, Wallet, Mail, Moderation, Market, Contacts, Phone, Messages, Gallery, Maps, Clock, Sound, Settings, Pulse, Flash, Camera, Garage, Home and Work as drop-in folder apps.
- **Social, money and work apps:** Pulse and Flash (social, clips), Market (classifieds), Banking and the Wallet ID card (transfers through kora_banking), Services (jobs, duty and configured actions through kora_core), Garage (kora_core vehicles, kora_garages names), Property (your housing tables) and a moderation queue (off by default). Each can be switched off in `Config.Apps`.
- **Third-party apps:** sandboxed iframe apps declared by manifest and built with `@kora/phone-sdk` (server-checked permissions, per-app storage and callbacks; see [.workspace/docs/apps.md](.workspace/docs/apps.md)), plus the lb-phone, sd-phone, 17mov_Phone, yseries and high-phone custom-app export aliases.
- **Personal security:** optional PINs, simulated character-based Face ID with a backup PIN, cloud backup/restore and recovery codes.
- **Physical ownership:** multiple handsets, one selected phone, removable SIMs and persistent serials that stay with the inventory items.
- **City services:** configured NPC and authorised business counters, handset/SIM sales, SIM replacement, account recovery, resale and public/private Wi-Fi.
- **Mail:** offline system mail from trusted server scripts, one-use Accept actions and informational transaction notes.

### Your handset, SIM and account

The **handset** carries its local content, screen lock and cloud login. The **SIM** carries the phone number and routes new calls and texts. The **cloud account** backs up contacts, messages, photos and preferences for restoration on another handset.

Moving a SIM does not grant access to the previous handset's conversations or cloud account. Replacing a stolen SIM keeps the number and permanently revokes the old SIM. Without an active SIM, local apps remain available and cloud services can use configured Wi-Fi.

System Mail is character-owned, so job offers, billing messages and activity notes stay private when a handset is traded.

## Requirements

Use the resource names below. The normal install path is the [Kora installer](https://github.com/KoraFiveM/kora-installer) or the [txAdmin recipe](https://github.com/KoraFiveM/txAdminRecipe).

| Resource/service | Used for |
|---|---|
| `kora_lib` | Config handler, callbacks, keybinds, language files, logging, interactions and screenshots |
| `kora_sql` | Database access and table setup |
| `kora_core` | Character identity, shared items, jobs, money and owned vehicles |
| `kora_inventory` | Physical handset/SIM ownership and locked inventory changes (must export `PhoneItemTransaction`) |
| `kora_theme` | Shared theme runtime and client bridge |
| `kora_voice` | Call audio |
| `kora_banking` (optional) | Bank transfers (`ExecuteTransaction`); its `Config.transactionCallers` must list `kora_phone` (its default does) |
| `kora_multijob`, `kora_garages` (optional) | Duty lock for configured jobs; garage names in the Garage app |
| `kora_target`, `kora_hud` (optional) | Third-eye **Share phone number**; minimap layout after the Maps app |
| **Fivemanage** | Saved photo and message-media hosting (`Config.Server.Media.Provider`); photos are captured by kora_lib's screenshot module |

`pma-voice` is no longer used: call audio goes through `kora_voice`'s native API.

Live video travels through WebRTC, directly or through your configured TURN relay. It does not use Fivemanage as a streaming service.

## Installation

### 1. Install the resource

Place this resource in your server's resources folder and name its directory **`kora_phone`**. The inventory gateway also still accepts the old folder name `kora_phone-stevie`.

`kora_inventory` exports `PhoneItemTransaction` natively; it handles handset binding, SIM exchange and resale through inventory authority. Start-up stops if it is missing.

Keep one phone provider enabled. Stop the previous phone before starting this replacement.

### 2. Choose the database setup

| Your database | What to do |
|---|---|
| **New server (empty database)** | Nothing to do: startup creates the tables from `server/schema.lua`. No migrations or data conversion exist. |

The tables are declared in `server/schema.lua` and `server/sdk/schema.lua` and created by `Kora.sql.ensureTables` at start. There are no SQL files and no migrations.

See [deployment and rollback](.workspace/docs/three-handsets.md) for backups.

### 3. Configure your city

| File | Settings |
|---|---|
| [config/shared.lua](config/shared.lua) | Phone item requirement, number format, limits, `Config.Apps` switches, share-number rules, and the client settings (phone command and key, death restriction, notification sound, camera, animation) |
| [config/handsets.lua](config/handsets.lua) | Models, shop stock/prices, business jobs, counter locations, SIM-swap rules and Wi-Fi hotspots |
| [config/server.lua](config/server.lua) | Rate limits, banking, jobs, PIN lockout, wallet, garage and property sources, media provider and limits, calls, STUN and video configuration |
| `config.local.lua` | Your overrides, written by the in-game `/config` editor (ACE `kora_lib.config.edit`); you can also edit it by hand. Never committed |

See [.workspace/docs/configuration.md](.workspace/docs/configuration.md) for every option. [config/client.lua](config/client.lua) is only a note.

Circuit Mobile counters are preset at the Digital Den doors (Vinewood, Mirror Park, Sinner St) and Alta St; add more entries under `shops` for other stores. Replace the example shop coordinates, business job names and hotspot settings for your server. SIM swapping supports `player`, `shop` or `both`; the default is `both`.

`Config.ConsumeSimOnInstall` (default `true`, in `config/handsets.lua`): inserting a SIM moves its item into the phone so exactly one SIM item leaves the inventory, and removing it returns the same item with its number. The inventory gateway does the move; the phone re-checks the result and corrects it through `kora_inventory` `RemoveItem`/`AddItem` if the SIM was left loose or lost. Set `false` to skip the re-check.

### 4. Add your server configuration

Set secrets **before** starting the resources. Keep the PIN pepper stable between restarts and include it in your secure server backups.

```cfg
set kora_phone_pin_pepper "REPLACE_WITH_A_LONG_RANDOM_SECRET"
set kora_fivemanage_token "YOUR_FIVEMANAGE_TOKEN"
set kora_phone_workshop_wifi_password "YOUR_PRIVATE_HOTSPOT_PASSWORD"

ensure kora_lib
ensure kora_sql
ensure kora_core
ensure kora_inventory
ensure kora_theme
ensure kora_voice
ensure kora_banking

ensure kora_phone
```

<details>
<summary><strong>Optional TURN relay for video calls</strong></summary>

Add these alongside the convars above when using a TURN service that supports time-limited REST credentials:

```cfg
set kora_phone_turn_urls "turn:YOUR_TURN_HOST:3478"
set kora_phone_turn_secret "YOUR_TURN_REST_SHARED_SECRET"
```

STUN servers are configured in `Config.Calls.Video.IceServers` (`config/server.lua`, or `/config`). Keep API tokens and shared TURN secrets server-side.

</details>

## Using the phone

Use a handset from inventory, press **M** (rebindable in the game's key settings), or run **`/phone`** to open the selected handset. Players can visit a configured counter to buy their first phone without already owning one.

Settings is organised into **Appearance**, **Connections**, **Cloud account**, **Privacy & security**, **Sound & alerts**, and **About & resale**. Insert or remove SIMs, connect to Wi-Fi, set a PIN, enrol Face ID, and manage cloud recovery there. Save the cloud account ID and recovery code shown during registration.

| Action | Result |
|---|---|
| Close the Flip during a video call | Video pauses; voice continues. Reopening restores video. |
| Fold or unfold the Fold during a video call | The call moves between outer and inner displays without reconnecting. |
| Put any handset away | The call ends. |
| Select another handset | Any active call ends and the selected handset changes. |
| Prepare a handset for normal resale | Remove its SIM and perform an unlocked factory reset first. Cloud backups are preserved. |

## UI development

The repository includes built NUI assets. To work on the interface from a source checkout:

```sh
npm ci --prefix web
npm run dev --prefix web
```

The standalone preview uses demonstration data. Voice, game cameras, inventory and hosted media require the FiveM server. Rebuild before deploying frontend changes:

```sh
npm run build --prefix web
```

## Scope and deployment status

Every app listed above ships in this release, including Pulse, Flash, Market, Banking, Services, Garage, Property and the moderation queue; each can be turned off with `Config.Apps`. The `media.read`, `location` and `payments` SDK permissions are accepted in app manifests but do not gate any route yet. Legacy group history remains readable.

Battery, physical damage, account-based Wi-Fi calling and technician crafting/wiping/SIM-hacking gameplay are deferred.

Run `LUA=lua5.4 bash .workspace/test/run.sh` for the scripted checks (see [.workspace/test/README.md](.workspace/test/README.md)). Before production deployment, verify native calls/video, provider uploads and backup/rollback on an isolated copy of your server. Shop locations, permissions and hotspot routing buckets must match your setup.

Full documentation: see [.workspace/docs/](.workspace/docs/index.md).
