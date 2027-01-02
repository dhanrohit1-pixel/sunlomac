#!/usr/bin/env bash
# ==============================================================================
#   SUN LO Standalone — Build Lightweight macOS .pkg Installer
#   Compiles ONLY SUN LO.app (no DAW plugins, no cloudflared — uses Render relay!)
#   Env options:
#     MACOS_ARCHS="arm64"          (default: arm64;x86_64 Universal 2)
#   Outputs:
#     dist/SUN_LO_Standalone_macOS_Installer.pkg
# ==============================================================================
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
BUILD_DIR="$ROOT_DIR/build-macos-standalone"
OUT_DIR="$ROOT_DIR/dist"
STAGE_DIR="$OUT_DIR/pkg-stage-standalone"
SCRIPTS_DIR="$OUT_DIR/pkg-scripts-standalone"
RES_DIR="$OUT_DIR/pkg-resources-standalone"
FINAL_PKG="$OUT_DIR/SUN_LO_Standalone_macOS_Installer.pkg"
COMPONENT_PKG="$OUT_DIR/SUN_LO_Standalone_Component.pkg"
VERSION="3.3.0"
MACOS_ARCHS="${MACOS_ARCHS:-arm64;x86_64}"

WANT_ARM64=0
WANT_X64=0
case ";$MACOS_ARCHS;" in *";arm64;"*) WANT_ARM64=1 ;; esac
case ";$MACOS_ARCHS;" in *";x86_64;"*) WANT_X64=1 ;; esac

echo "=== Building SUN LO Standalone macOS Installer (.pkg) v$VERSION [$MACOS_ARCHS] ==="

mkdir -p "$BUILD_DIR" "$OUT_DIR"

# 1. Pre-fetch JUCE 8.0.3 tarball
JUCE_DIR="$BUILD_DIR/JUCE-8.0.3"
if [ ! -f "$JUCE_DIR/CMakeLists.txt" ]; then
    echo "[1/4] Downloading JUCE 8.0.3..."
    TMP_JUCE="$BUILD_DIR/juce.tar.gz"
    curl -fSL --retry 3 -o "$TMP_JUCE" "https://github.com/juce-framework/JUCE/archive/refs/tags/8.0.3.tar.gz"
    mkdir -p "$JUCE_DIR"
    tar -xzf "$TMP_JUCE" -C "$JUCE_DIR" --strip-components=1
    rm -f "$TMP_JUCE"
fi

# 2. Build ONLY the Standalone app target (much faster than VST3 + AU + Standalone)
echo "[2/4] Compiling SUN LO.app Standalone [$MACOS_ARCHS]..."
cmake -S "$ROOT_DIR" -B "$BUILD_DIR/cmake" \
    -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_OSX_ARCHITECTURES="$MACOS_ARCHS" \
    -DCMAKE_OSX_DEPLOYMENT_TARGET="11.0" \
    -DFETCHCONTENT_SOURCE_DIR_JUCE="$JUCE_DIR"

cmake --build "$BUILD_DIR/cmake" --config Release --target MasterStreamer_Standalone -j "$(sysctl -n hw.ncpu)"

APP_SRC="$(find "$BUILD_DIR/cmake" -maxdepth 6 -type d -name "SUN LO.app" | head -n 1)"
if [ -z "$APP_SRC" ]; then
    echo "ERROR: Could not locate compiled SUN LO.app!"
    exit 1
fi
echo "  Found: $APP_SRC"

# Ad-hoc sign the app bundle cleanly
find "$APP_SRC" -name '._*' -delete 2>/dev/null || true
codesign --force --deep --sign - "$APP_SRC"

# 3. Stage payload (/Applications/SUN LO.app + /Library/Application Support/SUN LO/server)
echo "[3/4] Staging SUN LO.app & lightweight server runtime (no cloudflared)..."
STAGE_SVR="$STAGE_DIR/Library/Application Support/SUN LO/server"
rm -rf "$STAGE_DIR" "$SCRIPTS_DIR" "$RES_DIR"
mkdir -p "$STAGE_DIR/Applications" "$STAGE_SVR/bin" "$SCRIPTS_DIR" "$RES_DIR"

ditto "$APP_SRC" "$STAGE_DIR/Applications/SUN LO.app"

# Copy server files (includes server.js v3.3.0 and relay_config.json)
rsync -a \
    --exclude '*.exe' \
    --exclude 'bin/' \
    --exclude '.env' \
    --exclude 'sunlo_server.log' \
    --exclude '.DS_Store' \
    --exclude 'public_tunnel_url.txt' \
    "$ROOT_DIR/server/" "$STAGE_SVR/"

# Install production Node deps if missing
if [ ! -d "$STAGE_SVR/node_modules/express" ] || [ ! -d "$STAGE_SVR/node_modules/ws" ] || [ ! -d "$STAGE_SVR/node_modules/werift" ] || [ ! -d "$STAGE_SVR/node_modules/opusscript" ]; then
    (cd "$STAGE_SVR" && npm install --omit=dev --no-audit --no-fund)
fi

fetch_node() {
    local narch="$1"
    echo "  Fetching Node.js v22.12.0 (${narch})..."
    local tmp
    tmp="$(mktemp -d "${TMPDIR:-/tmp}/node_${narch}.XXXXXX")"
    curl -fSL --retry 3 "https://nodejs.org/dist/v22.12.0/node-v22.12.0-${narch}.tar.gz" | tar -xz -C "$tmp" --strip-components=1
    cp "$tmp/bin/node" "$STAGE_SVR/bin/node-${narch}"
    chmod +x "$STAGE_SVR/bin/node-${narch}"
    codesign --force --sign - "$STAGE_SVR/bin/node-${narch}"
    rm -rf "$tmp"
}

fetch_ffmpeg() {
    local farch="$1"
    local tmp_gz="$BUILD_DIR/ffmpeg-${farch}.gz"
    local tmp_bin="$STAGE_SVR/bin/ffmpeg-${farch}"
    echo "  Fetching static ffmpeg (${farch})..."
    curl -fSL --retry 3 --max-time 180 -o "$tmp_gz" \
        "https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-darwin-${farch}.gz"
    gzip -dc "$tmp_gz" > "$tmp_bin"
    rm -f "$tmp_gz"
    chmod +x "$tmp_bin"
    codesign --force --sign - "$tmp_bin"
}

if [ "$WANT_ARM64" = "1" ]; then
    fetch_node "darwin-arm64"
    fetch_ffmpeg "arm64"
fi
if [ "$WANT_X64" = "1" ]; then
    fetch_node "darwin-x64"
    fetch_ffmpeg "x64"
fi

# Postinstall selects the native architecture runtime, strips quarantine, and restarts any old server
cat > "$SCRIPTS_DIR/postinstall" << 'EOF'
#!/bin/sh
set -e

SVR_DIR="/Library/Application Support/SUN LO/server"
SVR_BIN="$SVR_DIR/bin"
HW_ARM64="$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)"
UNAME_ARCH="$(uname -m)"

if [ "$HW_ARM64" = "1" ] || [ "$UNAME_ARCH" = "arm64" ]; then
    [ -x "$SVR_BIN/node-darwin-arm64" ] && mv -f "$SVR_BIN/node-darwin-arm64" "$SVR_BIN/node"
    [ -x "$SVR_BIN/ffmpeg-arm64" ] && mv -f "$SVR_BIN/ffmpeg-arm64" "$SVR_BIN/ffmpeg"
else
    [ -x "$SVR_BIN/node-darwin-x64" ] && mv -f "$SVR_BIN/node-darwin-x64" "$SVR_BIN/node"
    [ -x "$SVR_BIN/ffmpeg-x64" ] && mv -f "$SVR_BIN/ffmpeg-x64" "$SVR_BIN/ffmpeg"
fi

# Fallback if a single-arch pkg was installed
[ ! -x "$SVR_BIN/node" ] && [ -x "$SVR_BIN/node-darwin-arm64" ] && mv -f "$SVR_BIN/node-darwin-arm64" "$SVR_BIN/node"
[ ! -x "$SVR_BIN/ffmpeg" ] && [ -x "$SVR_BIN/ffmpeg-arm64" ] && mv -f "$SVR_BIN/ffmpeg-arm64" "$SVR_BIN/ffmpeg"
[ ! -x "$SVR_BIN/node" ] && [ -x "$SVR_BIN/node-darwin-x64" ] && mv -f "$SVR_BIN/node-darwin-x64" "$SVR_BIN/node"
[ ! -x "$SVR_BIN/ffmpeg" ] && [ -x "$SVR_BIN/ffmpeg-x64" ] && mv -f "$SVR_BIN/ffmpeg-x64" "$SVR_BIN/ffmpeg"

rm -f "$SVR_BIN/node-darwin-arm64" "$SVR_BIN/node-darwin-x64" "$SVR_BIN/ffmpeg-arm64" "$SVR_BIN/ffmpeg-x64" 2>/dev/null || true
chmod +x "$SVR_BIN/node" "$SVR_BIN/ffmpeg" 2>/dev/null || true
chmod -R a+rX "/Library/Application Support/SUN LO" 2>/dev/null || true
xattr -dr com.apple.quarantine "/Applications/SUN LO.app" "/Library/Application Support/SUN LO" 2>/dev/null || true

pkill -f 'server/server.js' 2>/dev/null || true
exit 0
EOF
chmod +x "$SCRIPTS_DIR/postinstall"

cat > "$RES_DIR/Welcome.txt" << EOF
Welcome to SUN LO Standalone (macOS) v$VERSION!

This lightweight installer puts the standalone SUN LO app in your Applications folder with zero Terminal commands needed:

• Stream ALL Mac system audio (macOS 14.2+), any individual running app (Ableton, Logic, Spotify, Chrome, etc.), or any CoreAudio input (BlackHole, Loopback, audio interface, mic).
• Permanent Cloud Relay pre-configured (https://sunlo-relay.onrender.com) — instant links worldwide with two-way Talkback voice chat.
EOF

cat > "$RES_DIR/Conclusion.txt" << 'EOF'
Installation complete!

Open "SUN LO" from your Applications folder (or Spotlight).

On macOS 14.2+ (Sonoma / Sequoia), click "Allow" if macOS asks for System Audio Recording permission — that lets SUN LO capture your Mac output or selected app directly with zero virtual drivers needed.
EOF

HOST_ARCHS="arm64,x86_64"
if [ "$WANT_ARM64" = "1" ] && [ "$WANT_X64" = "0" ]; then
    HOST_ARCHS="arm64"
elif [ "$WANT_ARM64" = "0" ] && [ "$WANT_X64" = "1" ]; then
    HOST_ARCHS="x86_64"
fi

cat > "$RES_DIR/distribution.xml" << EOF
<?xml version="1.0" encoding="utf-8"?>
<installer-gui-script minSpecVersion="2">
    <title>SUN LO Standalone (macOS)</title>
    <options customize="never" require-scripts="false" hostArchitectures="$HOST_ARCHS"/>
    <welcome file="Welcome.txt" mime-type="text/plain"/>
    <conclusion file="Conclusion.txt" mime-type="text/plain"/>
    <domains enable_localSystem="true"/>
    <choices-outline>
        <line choice="default">
            <line choice="com.sunlo.st1.standalone.pkg"/>
        </line>
    </choices-outline>
    <choice id="default"/>
    <choice id="com.sunlo.st1.standalone.pkg" visible="false">
        <pkg-ref id="com.sunlo.st1.standalone.pkg"/>
    </choice>
    <pkg-ref id="com.sunlo.st1.standalone.pkg" version="$VERSION" onConclusion="none">SUN_LO_Standalone_Component.pkg</pkg-ref>
</installer-gui-script>
EOF

echo "[4/4] Building SUN_LO_Standalone_macOS_Installer.pkg..."
pkgbuild \
    --root "$STAGE_DIR" \
    --scripts "$SCRIPTS_DIR" \
    --identifier "com.sunlo.st1.standalone.pkg" \
    --version "$VERSION" \
    --install-location "/" \
    "$COMPONENT_PKG"

if [ -n "${DEVELOPER_ID_INSTALLER:-}" ]; then
    productbuild \
        --distribution "$RES_DIR/distribution.xml" \
        --resources "$RES_DIR" \
        --package-path "$OUT_DIR" \
        --sign "$DEVELOPER_ID_INSTALLER" \
        "$FINAL_PKG"
else
    productbuild \
        --distribution "$RES_DIR/distribution.xml" \
        --resources "$RES_DIR" \
        --package-path "$OUT_DIR" \
        "$FINAL_PKG"
fi
rm -f "$COMPONENT_PKG"

echo "=== DONE ==="
ls -lh "$FINAL_PKG"
