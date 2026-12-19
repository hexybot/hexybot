#!/usr/bin/env bash
set -euo pipefail

fixture=$(cd "$(dirname "$0")" && pwd)
platform=$1
device=$2
variant=$3
build=$4
mkdir -p "$build"

case "$platform" in
  ios)
    app="$build/Checkout.app"
    mkdir -p "$app"
    cp "$fixture/Info.plist" "$app/"
    defines=()
    if [[ "$variant" == base ]]; then defines=(-D SEEDED_REGRESSION); fi
    xcrun --sdk iphonesimulator swiftc -parse-as-library \
      -sdk "$(xcrun --sdk iphonesimulator --show-sdk-path)" \
      -target "$(uname -m)-apple-ios17.0-simulator" \
      ${defines[@]+"${defines[@]}"} "$fixture/Checkout.swift" -o "$app/Checkout"
    codesign --force --sign - "$app"
    xcrun simctl ui "$device" content_size accessibility-large
    xcrun simctl status_bar "$device" override --time '9:41' --dataNetwork wifi --wifiMode active --wifiBars 3 --cellularMode active --cellularBars 4 --batteryState discharging --batteryLevel 100
    xcrun simctl install "$device" "$app"
    ;;
  android)
    sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:?Set ANDROID_HOME to the Android SDK}}
    tools="$sdk/build-tools/36.0.0"
    jar="$sdk/platforms/android-36/android.jar"
    mkdir -p "$build/classes" "$build/dex"
    javac --release 8 -classpath "$jar" -d "$build/classes" "$fixture/Checkout.java"
    "$tools/d8" --lib "$jar" --min-api 23 --output "$build/dex" \
      "$build/classes/org/hexybot/checkoutpilot/Checkout.class"
    "$tools/aapt2" link -I "$jar" --manifest "$fixture/AndroidManifest.xml" \
      --min-sdk-version 23 --target-sdk-version 34 -o "$build/resources.apk"
    (cd "$build/dex" && zip -q "$build/resources.apk" classes.dex)
    "$tools/zipalign" -f 4 "$build/resources.apk" "$build/aligned.apk"
    key="$build/../pilot.jks"
    if [[ ! -f "$key" ]]; then
      keytool -genkeypair -keystore "$key" -storepass android -keypass android \
        -alias pilot -dname 'CN=Ephemeral Checkout Pilot' -keyalg RSA -validity 1
    fi
    "$tools/apksigner" sign --ks "$key" --ks-pass pass:android \
      --out "$build/checkout.apk" "$build/aligned.apk"
    adb -s "$device" shell settings put system font_scale 1.5
    adb -s "$device" shell input keyevent KEYCODE_WAKEUP
    adb -s "$device" shell wm dismiss-keyguard
    # The pilot creates a new signing key on each invocation.
    if [[ "$variant" == base ]] && adb -s "$device" shell pm path org.hexybot.checkoutpilot | grep -q '^package:'; then
      adb -s "$device" uninstall org.hexybot.checkoutpilot
    fi
    adb -s "$device" install --no-incremental -r "$build/checkout.apk"
    ;;
  *) exit 2 ;;
esac
