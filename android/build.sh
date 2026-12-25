#!/usr/bin/env bash
# Сборка без Gradle и Android Studio: aapt2 → javac → d8 → zipalign → apksigner.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SRC="$ROOT/android/app/src/main"
GAME_HTML=${GAME_HTML:-"$ROOT/strg_v5.html"}
APP_VERSION_CODE=${APP_VERSION_CODE:-3}
OUT=${OUT:-"$ROOT/Storage-8763.apk"}
: "${JAVA_HOME:?Укажите JAVA_HOME — JDK 17+}"
: "${KEYSTORE:?Укажите KEYSTORE — persistent release key, не debug key}"
: "${KEYSTORE_PASS_FILE:?Укажите KEYSTORE_PASS_FILE — файл с паролем в одной строке}"
ANDROID_BT=${ANDROID_BT:-"${ANDROID_HOME:-}/build-tools/34.0.0"}
ANDROID_JAR=${ANDROID_JAR:-"${ANDROID_HOME:-}/platforms/android-34/android.jar"}
KEY_ALIAS=${KEY_ALIAS:-storage8763}
export PATH="$JAVA_HOME/bin:$ANDROID_BT:$PATH"

for tool in javac java keytool; do
  [[ -x "$JAVA_HOME/bin/$tool" ]] || { echo "Нет $tool в $JAVA_HOME/bin" >&2; exit 1; }
done
for tool in aapt2 d8 zipalign apksigner; do
  [[ -x "$ANDROID_BT/$tool" ]] || { echo "Нет $tool в $ANDROID_BT" >&2; exit 1; }
done
[[ -f "$ANDROID_JAR" ]] || { echo "Нет android.jar: $ANDROID_JAR" >&2; exit 1; }
[[ -f "$GAME_HTML" ]] || { echo "Нет HTML игры: $GAME_HTML" >&2; exit 1; }
grep -q "android:versionCode=\"$APP_VERSION_CODE\"" "$SRC/AndroidManifest.xml" || { echo "APP_VERSION_CODE не совпадает с AndroidManifest.xml" >&2; exit 1; }
[[ -f "$KEYSTORE" ]] || { echo "Нет keystore: $KEYSTORE" >&2; exit 1; }
[[ -f "$KEYSTORE_PASS_FILE" ]] || { echo "Нет файла пароля: $KEYSTORE_PASS_FILE" >&2; exit 1; }

CONFIG="$ROOT/android/app/src/main/java/ru/luckyb0ne/storage8763/GameConfig.java"
BUNDLED_VERSION=$(sed -n 's/.*BUNDLED_VERSION = "\([^"]*\)";.*/\1/p' "$CONFIG")
BUNDLED_CODE=$(sed -n 's/.*BUNDLED_CONTENT_CODE = \([0-9][0-9]*\);.*/\1/p' "$CONFIG")
[[ -n "$BUNDLED_VERSION" && -n "$BUNDLED_CODE" ]] || { echo "Не прочитан GameConfig.java" >&2; exit 1; }
grep -Fq "const GAME_VERSION = '$BUNDLED_VERSION', GAME_CONTENT_CODE = $BUNDLED_CODE;" "$GAME_HTML" || {
  echo "Версия $GAME_HTML не совпадает с GameConfig.java" >&2; exit 1;
}
grep -q '<!-- STORAGE8763-CONTENT-V1 -->' "$GAME_HTML" || { echo "Нет маркера контента" >&2; exit 1; }

B=$(mktemp -d /tmp/storage8763-apk.XXXXXX)
trap 'rm -rf "$B"' EXIT
mkdir -p "$B/stage" "$B/gen" "$B/classes" "$B/dex"
cp -r "$SRC/." "$B/stage/"
mkdir -p "$B/stage/assets"
cp "$GAME_HTML" "$B/stage/assets/game.html"

echo '== [1/5] Ресурсы и манифест =='
"$ANDROID_BT/aapt2" compile --dir "$B/stage/res" -o "$B/compiled.zip"
"$ANDROID_BT/aapt2" link \
  -o "$B/base.apk" -I "$ANDROID_JAR" \
  --manifest "$B/stage/AndroidManifest.xml" \
  --min-sdk-version 23 --target-sdk-version 34 \
  --version-code "$APP_VERSION_CODE" --version-name "$BUNDLED_VERSION" \
  --java "$B/gen" -A "$B/stage/assets" "$B/compiled.zip"

echo '== [2/5] Java =='
find "$B/gen" "$B/stage/java" -name '*.java' -print > "$B/sources.txt"
javac --release 8 -encoding UTF-8 \
  -cp "$ANDROID_JAR" -d "$B/classes" @"$B/sources.txt"

echo '== [3/5] DEX =='
# Источников немного, поэтому обычный список аргументов короче и надёжнее argfile d8.
"$ANDROID_BT/d8" --lib "$ANDROID_JAR" --min-api 23 --output "$B/dex" \
  $(find "$B/classes" -name '*.class' -print)

echo '== [4/5] Пакет и выравнивание =='
(cd "$B/dex" && zip -q -j "$B/base.apk" classes.dex)
"$ANDROID_BT/zipalign" -f -p 4 "$B/base.apk" "$B/aligned.apk"

echo '== [5/5] Подпись release key =='
mkdir -p "$(dirname "$OUT")"
"$ANDROID_BT/apksigner" sign \
  --ks "$KEYSTORE" --ks-key-alias "$KEY_ALIAS" \
  --ks-pass "file:$KEYSTORE_PASS_FILE" \
  --min-sdk-version 23 \
  --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true \
  --v4-signing-enabled false \
  --out "$OUT" "$B/aligned.apk"

echo '== Проверки =='
"$ANDROID_BT/apksigner" verify --verbose --print-certs "$OUT"
"$ANDROID_BT/zipalign" -c -p 4 "$OUT"
"$ANDROID_BT/aapt2" dump badging "$OUT" | grep -E '^(package|sdkVersion|targetSdkVersion|application-label|launchable-activity):'
SOURCE_HASH=$(sha256sum "$GAME_HTML" | awk '{print $1}')
APK_HASH=$(unzip -p "$OUT" assets/game.html | sha256sum | awk '{print $1}')
[[ "$SOURCE_HASH" == "$APK_HASH" ]] || { echo "HTML внутри APK отличается от источника" >&2; exit 1; }
APK_SHA=$(sha256sum "$OUT" | awk '{print $1}')
printf 'HTML SHA-256: %s\nAPK SHA-256:  %s\n' "$SOURCE_HASH" "$APK_SHA"
ls -lh "$OUT"
echo 'STORAGE8763_APK_OK'
