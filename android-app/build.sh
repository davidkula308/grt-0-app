#!/usr/bin/env bash
# Builds public/downloads/grt0-android.apk, a small WebView shell that opens the
# deployed GRT. 0 web app as an installable Android application.
#
# Required environment:
#   ANDROID_JAR    path to platforms/android-34/android.jar
#   BUILD_TOOLS    path to build-tools/34.0.0 (aapt2, d8, zipalign, apksigner)
#   JAVA_HOME      JDK 17+
#   KEYSTORE_PATH  release keystore (.jks) — keep it out of the repo
#   KEYSTORE_PASS  keystore password (same as key password)
#   KEY_ALIAS      key alias inside the keystore (default: grt0)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$ROOT/.." && pwd)"
BUILD_DIR="${BUILD_DIR:-$ROOT/build}"
OUT_APK="$REPO/public/downloads/grt0-android.apk"

: "${ANDROID_JAR:?Set ANDROID_JAR to the platform android.jar}"
: "${BUILD_TOOLS:?Set BUILD_TOOLS to the Android build-tools directory}"
: "${KEYSTORE_PATH:?Set KEYSTORE_PATH to the signing keystore}"
: "${KEYSTORE_PASS:?Set KEYSTORE_PASS to the keystore password}"
KEY_ALIAS="${KEY_ALIAS:-grt0}"
if [ -n "${JAVA_HOME:-}" ]; then export PATH="$JAVA_HOME/bin:$PATH"; fi
export PATH="$BUILD_TOOLS:$PATH"

rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR/classes" "$BUILD_DIR/dex" "$(dirname "$OUT_APK")"

aapt2 compile --dir "$ROOT/res" -o "$BUILD_DIR/res.zip"
aapt2 link \
  -o "$BUILD_DIR/base.apk" \
  -I "$ANDROID_JAR" \
  --manifest "$ROOT/AndroidManifest.xml" \
  -R "$BUILD_DIR/res.zip" \
  --auto-add-overlay

javac -source 8 -target 8 -Xlint:-options \
  -bootclasspath "$ANDROID_JAR" \
  -d "$BUILD_DIR/classes" \
  "$ROOT/src/app/grt0/bot/MainActivity.java"

d8 --release --min-api 24 --lib "$ANDROID_JAR" \
  --output "$BUILD_DIR/dex" \
  "$BUILD_DIR/classes/app/grt0/bot/MainActivity.class"

(cd "$BUILD_DIR/dex" && zip -q "$BUILD_DIR/base.apk" classes.dex)

zipalign -f 4 "$BUILD_DIR/base.apk" "$BUILD_DIR/aligned.apk"

apksigner sign \
  --ks "$KEYSTORE_PATH" \
  --ks-key-alias "$KEY_ALIAS" \
  --ks-pass "pass:$KEYSTORE_PASS" \
  --key-pass "pass:$KEYSTORE_PASS" \
  --v1-signing-enabled true \
  --v2-signing-enabled true \
  --v4-signing-enabled false \
  --out "$OUT_APK" \
  "$BUILD_DIR/aligned.apk"

apksigner verify --verbose "$OUT_APK"
echo "Built $OUT_APK"
