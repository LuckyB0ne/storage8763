# Storage №8763 — Android shell

The APK is a native, offline-first WebView shell around the same self-contained HTML game. It is not a wrapper around a remote website.

## What is packaged

- `assets/game.html` inside the APK is produced at build time from the repository-root `strg_v6.html`; the duplicate generated source-tree asset is ignored by Git.
- `MainActivity.java` owns the WebView, private game storage, Back handling, network checks and user-consented updates.
- `GameUpdater.java` downloads only HTTPS content from `luckyb0ne.github.io/storage8763/`, checks the exact byte count, SHA-256, UTF-8, content marker, Android bridge and internal version/code, then installs via a same-directory temporary-file rename.
- `GameConfig.java` contains the shell code and the initially bundled content version/code. `SHELL_CODE` changes only when the native shell needs a new APK; `BUNDLED_CONTENT_CODE` changes when a new HTML is bundled.
- `make_version.py` generates the public `version.json` from the actual HTML bytes.

Release 1.5 uses APK `versionCode 4` / `versionName 1.5`, `SHELL_CODE 1`, and bundled **content code 6**. The marker `STORAGE8763-CONTENT-V1` identifies the **content format/bridge contract**, not the display version. The independent integer `GAME_CONTENT_CODE` is the update ordering value. Exact APK/HTML hashes and sizes are recorded in the repository-root `README.md` and `version.json`.

The bundled game has one per-player `ammo` pool for both shots and placed blocks. Turret magazines/reloading and the touch reload button are absent. The battle HUD contains only name, HP and shared ammo on two side panels; crates can be collected by overlap while airborne, without crate legends, letter markers or floating text labels. Version 1.5 also removes the last obsolete reload wording from the visible touch help.

## Build an APK

Requirements: JDK 17+, Android build-tools 34, and `android.jar` from platform 34. No Gradle or Android Studio is required.

```bash
export JAVA_HOME=/path/to/jdk-17
export ANDROID_BT=/path/to/build-tools/34.0.0
export ANDROID_JAR=/path/to/platforms/android-34/android.jar
export KEYSTORE=/secure/path/storage8763.jks
export KEYSTORE_PASS_FILE=/secure/path/store-password
export KEY_ALIAS=storage8763
export OUT="$PWD/Storage-8763.apk"
./android/build.sh
```

`KEYSTORE_PASS_FILE` contains one password line and must be readable only by the builder. The script uses that password for the PKCS12 key as well; use a separate signing setup if your key password differs. The keystore and password are deliberately not in Git. Back up the release keystore securely: a future replacement APK must use the same signer to install over the existing app. Content-only HTML updates do not need the keystore.

The build runs `aapt2 → javac --release 8 → d8 → zipalign → apksigner`, verifies v1/v2/v3 signatures and alignment, checks the manifest badging, and compares the HTML inside the APK with the source hash. It requires the HTML version/code to match `GameConfig.java` so an accidental stale bundle cannot be published. `APP_VERSION_CODE` defaults to **4** and must match `AndroidManifest.xml`; increment both for a future APK release.

## Publish a content update

1. Add a new self-contained `strg_vN.html`; keep old files for rollback. Increment `GAME_CONTENT_CODE` and the display `GAME_VERSION` (`1.5`, `1.6`, …). Do not reuse a code.
2. If the new HTML needs a newer native bridge, increment `SHELL_CODE`, build and publish a newly signed APK first. Otherwise leave the shell unchanged.
3. Run:

   ```bash
   python3 android/make_version.py strg_vN.html --min-shell-code 1
   ```

   For a new shell requirement, pass its actual code instead of `1`.
4. Publish the HTML and the resulting root `version.json` together on GitHub Pages. The stable APK URL can remain `Storage-8763.apk` when only content changes. When the APK itself changes, publish the new signed APK before or together with a manifest that requires its shell code; never point the stable HTML/APK links at missing artifacts.
5. The app checks on launch, every six hours while resumed, when connectivity returns, and when the in-game **ПРОВЕРИТЬ ОБНОВЛЕНИЯ** button is pressed. It asks before downloading. A bad download never replaces the current HTML; the previous verified copy is retained for rollback.

Update networking is exclusively in the native updater. The offline game makes no external requests. A network battle is different: after explicit user input, the HTML opens a direct WebSocket to the selected relay. See the repository-root `RELAY.md`.

## Network battle in the shell

- The ordinary game, settings, custom levels and draft remain offline. Only the optional 1×1 room needs a relay.
- Android accepts **`wss://` only**. This matches `android:usesCleartextTraffic="false"`; desktop/local browser `ws://` support does not weaken the APK guard.
- The host simulates the battle and the guest sends input masks and receives schema-checked snapshots. The relay forwards packets but does not simulate the game.
- Both players must use the same content code (**6 for version 1.5**). Snapshots carry the canonical player `ammo`, not independent turret magazines. A disconnect ends the active battle; there is no resumed network save.
- No public relay is hard-coded or deployed by the Android build. Availability from Russia without a VPN has not been tested.

## Storage and security

The three existing keys are preserved: `svalka_robots_settings_v1`, `svalka_robots_levels_v1`, and `svalka_robots_draft_v1`. On Android the native app-private `SharedPreferences` are authoritative. On first read, an existing WebView `localStorage` value is copied once into native storage and removed from the old copy; subsequent HTML origin changes therefore retain settings, custom levels and drafts. Deletion removes both copies. Browser storage on a different HTTPS origin cannot be read by a file:// APK automatically.

Only the three game keys are exposed through `StorageAndroid`. The relay preference uses the separate WebView key `svalka_robots_relay_v1` and is not exposed through that native bridge. Game storage keys are not sent in network packets.

The WebView may load only the bundled asset or the currently selected verified private HTML file; external navigation is blocked on both old and new Android callback APIs. The app requests only `INTERNET` and `ACCESS_NETWORK_STATE`, with cleartext traffic disabled. APK/EXE download buttons and keyboard/desktop control choices are not part of the APK UI; joystick, arrows and cross/D-pad touch schemes remain available, without a reload action.

The relay operator can see connection metadata and game packets. Room codes are not passwords, and the host-authoritative model is not anti-cheat protection. Use a trusted `wss://` deployment with appropriate connection/rate limits.

## Validation performed in the build workspace

- JVM fake-transport updater tests with v6 fixtures: **34/34** — valid installation, bad hash/size/version/content/URL/host/JSON/UTF-8, traversal, corrupt existing target and atomic cleanup.
- A separate real `version.json` + `strg_v6.html` + fake-download installation check passed with the final byte count and SHA-256.
- Java compilation against Android API 34; DEX, resource, manifest, signature and zipalignment inspection. The release signer matches the published 1.2–1.4 APKs; the APK contains byte-identical `strg_v6.html`.
- Repository-root `npm test`: relay **26/26**, network **72 assertions**, Android/jsdom **35/35**, and offline smoke for all nine maps/sprites/full frames plus **14 focused v6 regressions**.
- Android/jsdom uses a `file://` origin and a narrow fake native bridge; it verifies storage migration/priority, manual update bridge, Back handling, touch schemes, absence of the reload control/wording and WSS normalization.
- Network/jsdom drives the real game `loop()` manually and uses the real relay. It checks shared shot/block spending and replication, rejection of legacy magazine fields, online banner timing and UTF-8 byte-budget refusal that closes the room rather than leaving a stale guest frame.

A physical-device/emulator run, real browser RAF/canvas/touch testing, a public relay deployment, and Russia-without-VPN testing are still required before calling those paths device- or network-certified. Building and static inspection are not substitutes for those tests.
