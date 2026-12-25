# Storage №8763 — Android shell

The APK is a native, offline-first WebView shell around the same self-contained HTML game. It is not a wrapper around a remote website.

## What is packaged

- `assets/game.html` inside the APK is produced at build time from the repository-root `strg_vN.html`; the duplicate generated source-tree asset is ignored by Git.
- `MainActivity.java` owns the WebView, private game storage, Back handling, network checks and user-consented updates.
- `GameUpdater.java` downloads only HTTPS content from `luckyb0ne.github.io/storage8763/`, checks the exact byte count, SHA-256, UTF-8, content marker, Android bridge and internal version/code, then installs via a same-directory temporary-file rename.
- `GameConfig.java` contains the shell code and the initially bundled content version/code. `SHELL_CODE` changes only when the native shell needs a new APK; `BUNDLED_CONTENT_CODE` changes when a new HTML is bundled.
- `make_version.py` generates the public `version.json` from the actual HTML bytes.

The marker `STORAGE8763-CONTENT-V1` identifies the **content format/bridge contract**, not the display version. The independent integer `GAME_CONTENT_CODE` is the update ordering value (the initial 1.2 HTML uses code 3).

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

The build runs `aapt2 → javac --release 8 → d8 → zipalign → apksigner`, verifies v1/v2/v3 signatures and alignment, checks the manifest badging, and compares the HTML inside the APK with the source hash. It requires the HTML version/code to match `GameConfig.java` so an accidental stale bundle cannot be published.

## Publish a content update

1. Add a new self-contained `strg_vN.html`; keep old files for rollback. Increment `GAME_CONTENT_CODE` and the display `GAME_VERSION` (`1.2`, `1.3`, …). Do not reuse a code.
2. If the new HTML needs a newer native bridge, increment `SHELL_CODE`, build and publish a newly signed APK first. Otherwise leave the shell unchanged.
3. Run:

   ```bash
   python3 android/make_version.py strg_vN.html --min-shell-code 1
   ```

   For a new shell requirement, pass its actual code instead of `1`.
4. Publish the HTML and the resulting root `version.json` together on GitHub Pages. The stable APK URL can remain `Storage-8763.apk` when only content changes.
5. The app checks on launch, every six hours while resumed, when connectivity returns, and when the in-game **ПРОВЕРИТЬ ОБНОВЛЕНИЯ** button is pressed. It asks before downloading. A bad download never replaces the current HTML; the previous verified copy is retained for rollback.

The browser HTML does not fetch the manifest. Networking is exclusively in the native updater; the public game remains usable with no network and makes no external requests.

## Storage and security

The three existing keys are preserved: `svalka_robots_settings_v1`, `svalka_robots_levels_v1`, and `svalka_robots_draft_v1`. On Android the native app-private `SharedPreferences` are authoritative. On first read, an existing WebView `localStorage` value is copied once into native storage and removed from the old copy; subsequent HTML origin changes therefore retain settings, custom levels and drafts. Deletion removes both copies. Browser storage on a different HTTPS origin cannot be read by a file:// APK automatically.

Only the three game keys are exposed through `StorageAndroid`. The WebView may load only the bundled asset or the currently selected verified private HTML file; external navigation is blocked on both old and new Android callback APIs. The app requests only `INTERNET` and `ACCESS_NETWORK_STATE`, with cleartext traffic disabled. APK/EXE download buttons and keyboard/desktop control choices are not part of the APK UI; joystick, arrows and cross/D-pad touch schemes remain available.

## Validation performed in the build workspace

- JVM fake-transport updater tests: valid installation, bad hash/size/version/content/URL/host/JSON/UTF-8, traversal, corrupt existing target and atomic cleanup.
- Java compilation against Android API 34; DEX, resource, manifest, signature and zipalignment inspection.
- HTML/jsdom smoke tests for offline operation, touch schemes, hidden desktop UI, native storage priority/migration, manual update bridge and Back handling.
- Physics tests for drowning, shore safety, floating Fortz maps and ordinary-map collapse.

A physical-device/emulator run is still required before calling the APK device-certified; building and static inspection are not a substitute for that test.
