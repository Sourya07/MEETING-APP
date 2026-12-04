#!/usr/bin/env bash
# Build Vinxa as a standalone release APK and install it on the phone connected over USB (adb).
# Usage (on your Mac, from the vinxa folder):   ./install-android.sh
# Optional: API_URL=https://xxxx.ngrok.app ./install-android.sh   (bake a public backend URL into the app)
set -euo pipefail
cd "$(dirname "$0")"
ROOT=$(pwd)

say() { printf "\n\033[1;35m▸ %s\033[0m\n" "$*"; }

# ---- tools -------------------------------------------------------------------
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
export PATH="$ANDROID_HOME/platform-tools:$PATH"
if [ -z "${JAVA_HOME:-}" ] && [ -d "/Applications/Android Studio.app/Contents/jbr/Contents/Home" ]; then
  export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"   # JDK 17+ bundled with Android Studio
fi
command -v adb >/dev/null || { echo "adb not found. Install Android Studio, or: brew install --cask android-platform-tools"; exit 1; }
[ -d "$ANDROID_HOME" ] || { echo "Android SDK not found at $ANDROID_HOME – install Android Studio or set ANDROID_HOME"; exit 1; }

# ---- phone -------------------------------------------------------------------
say "Looking for your phone"
adb start-server >/dev/null
DEVICE=$(adb devices | awk 'NR>1 && $2=="device" {print $1; exit}')
if [ -z "$DEVICE" ]; then
  adb devices
  echo "No authorised phone found. Plug it in, turn on Developer options → USB debugging, and tap 'Allow' on the phone."
  exit 1
fi
echo "Using $(adb -s "$DEVICE" shell getprop ro.product.model | tr -d '\r') ($DEVICE)"

# ---- backend URL baked into the app -------------------------------------------
IP=$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || echo "")
API="${API_URL:-http://${IP:-localhost}:4000}"
say "App will talk to the backend at $API  (change later in the app: Me → Server)"
echo "EXPO_PUBLIC_API_URL=$API" > app/.env

# ---- backend -----------------------------------------------------------------
say "Installing backend"
( cd backend
  [ -f .env ] || { cp .env.example .env; echo "Created backend/.env – add ANTHROPIC_API_KEY and ELEVENLABS_API_KEY to it"; }
  grep -q '^PUBLIC_BASE_URL=http://192.168.1.10:4000' .env && sed -i '' "s#^PUBLIC_BASE_URL=.*#PUBLIC_BASE_URL=$API#" .env || true
  npm install --silent )

# ---- app ---------------------------------------------------------------------
say "Installing app dependencies"
( cd app && npm install --silent )

say "Generating the native Android project"
( cd app && npx expo prebuild --platform android --clean --no-install )

say "Building release APK (first build takes a few minutes)"
( cd app/android && ./gradlew assembleRelease --console=plain )

APK="$ROOT/app/android/app/build/outputs/apk/release/app-release.apk"
say "Installing on the phone"
adb -s "$DEVICE" install -r "$APK"
# while the cable is plugged in, also let the phone reach the Mac's backend at localhost:4000
adb -s "$DEVICE" reverse tcp:4000 tcp:4000 || true
adb -s "$DEVICE" shell monkey -p com.calquors.vinxa -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1 || true

cp "$APK" "$ROOT/vinxa-release.apk"
say "Done! Vinxa is open on your phone. APK copied to ./vinxa-release.apk"
echo "Now start the backend in another terminal:   cd backend && npm start"
