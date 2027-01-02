#!/usr/bin/env bash
# ==============================================================================
#   SUN LO (Model ST-1) — Build Precompiled Universal macOS .pkg Installer
#   Run on macOS (local Mac or GitHub Actions macos-latest runner)
#   Produces:
#     dist/SUN_LO_macOS_Installer.pkg  (zero-command double-click installer!)
#     dist/SUN_LO_macOS_Prebuilt.zip   (prebuilt bundles + server fallback)
# ==============================================================================

set -e
set -o pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
BUILD_DIR="$ROOT_DIR/build-macos-pkg"
STAGE_DIR="$ROOT_DIR/dist/pkg-stage"
SCRIPTS_DIR="$ROOT_DIR/dist/pkg-scripts"
RES_DIR="$ROOT_DIR/dist/pkg-resources"
OUT_DIR="$ROOT_DIR/dist"
COMPONENT_PKG="$OUT_DIR/SUN_LO_Bef_Component.pkg"
FINAL_PKG="$OUT_DIR/SUN_LO_Bef_Special_Edition_macOS_Installer.pkg"
VERSION="3.2.0"

echo "=== Building SUN LO — Bef Special Edition Universal macOS Installer (.pkg) v$VERSION ==="

rm -rf "$STAGE_DIR" "$SCRIPTS_DIR" "$RES_DIR" "$COMPONENT_PKG" "$FINAL_PKG"
mkdir -p "$BUILD_DIR" "$OUT_DIR" "$SCRIPTS_DIR" "$RES_DIR"

# 1. Fetch JUCE 8.0.3 tarball for fast deterministic CI builds
JUCE_DIR="$BUILD_DIR/JUCE-8.0.3"
if [ ! -f "$JUCE_DIR/CMakeLists.txt" ]; then
    echo "[1/5] Downloading JUCE 8.0.3..."
    TMP_JUCE="$(mktemp "${TMPDIR:-/tmp}/juce.XXXXXX.tar.gz")"
    curl -fSL --retry 3 -o "$TMP_JUCE" "https://github.com/juce-framework/JUCE/archive/refs/tags/8.0.3.tar.gz"
    mkdir -p "$JUCE_DIR"
    tar -xzf "$TMP_JUCE" -C "$JUCE_DIR" --strip-components=1
    rm -f "$TMP_JUCE"
fi
CMAKE_JUCE_ARG="-DFETCHCONTENT_SOURCE_DIR_JUCE=$JUCE_DIR"

# 2. Build Universal 2 (arm64 + x86_64) Release artifacts
echo "[2/5] Compiling Universal 2 (arm64;x86_64) VST3, AU, and Standalone..."
cmake -S "$ROOT_DIR" -B "$BUILD_DIR/cmake" \
    -G "Unix Makefiles" \
    -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_OSX_ARCHITECTURES="arm64;x86_64" \
    -DCMAKE_OSX_DEPLOYMENT_TARGET="11.0" \
    "$CMAKE_JUCE_ARG"

NCPU="$(sysctl -n hw.ncpu 2>/dev/null || echo 4)"
cmake --build "$BUILD_DIR/cmake" --config Release --parallel "$NCPU"

find_bundle() {
    find "$BUILD_DIR/cmake/plugin" -maxdepth 6 -name "$1" -type d | head -n 1
}

VST3_SRC="$(find_bundle "SUN LO Bef Edition.vst3")"
AU_SRC="$(find_bundle "SUN LO Bef Edition.component")"
APP_SRC="$(find_bundle "SUN LO Bef Edition.app")"

if [ ! -d "$VST3_SRC" ] || [ ! -d "$AU_SRC" ] || [ ! -d "$APP_SRC" ]; then
    echo "ERROR: Missing expected built bundle(s)."
    exit 1
fi

# 3. Stage payload (/Library/Audio/Plug-Ins/{VST3,Components}, /Applications, /Library/Application Support/SUN LO/server)
echo "[3/5] Staging bundles & dual-arch Node.js / cloudflared runtime..."
STAGE_SVR="$STAGE_DIR/Library/Application Support/SUN LO Bef Edition/server"
mkdir -p \
    "$STAGE_DIR/Library/Audio/Plug-Ins/VST3" \
    "$STAGE_DIR/Library/Audio/Plug-Ins/Components" \
    "$STAGE_DIR/Applications" \
    "$STAGE_SVR/bin"

sign_clean_bundle() {
    local src="$1"
    local dst="$2"
    ditto "$src" "$dst"
    rm -rf "$dst/Contents/Resources/server"
    find "$dst" -name '._*' -delete 2>/dev/null || true
    xattr -cr "$dst" 2>/dev/null || true
    codesign --force --deep --sign - "$dst"
    codesign --verify --deep --strict --verbose=2 "$dst"
    echo "  Verified: $dst ($(lipo -info "$dst/Contents/MacOS/SUN LO Bef Edition"))"
}

sign_clean_bundle "$VST3_SRC" "$STAGE_DIR/Library/Audio/Plug-Ins/VST3/SUN LO Bef Edition.vst3"
sign_clean_bundle "$AU_SRC" "$STAGE_DIR/Library/Audio/Plug-Ins/Components/SUN LO Bef Edition.component"
sign_clean_bundle "$APP_SRC" "$STAGE_DIR/Applications/SUN LO Bef Edition.app"

# Copy pure JS server files (exclude Windows .exe, .env secrets, logs & stale tunnel URLs)
rsync -a \
    --exclude '*.exe' \
    --exclude '.env' \
    --exclude 'public_tunnel_url.txt' \
    --exclude 'sunlo_server.log' \
    --exclude '.DS_Store' \
    --exclude '._*' \
    "$ROOT_DIR/server/" "$STAGE_SVR/"
mkdir -p "$STAGE_SVR/bin"

# Install production npm dependencies cleanly when node_modules isn't committed in git
if [ ! -d "$STAGE_SVR/node_modules/express" ] || [ ! -d "$STAGE_SVR/node_modules/ws" ] || [ ! -d "$STAGE_SVR/node_modules/werift" ] || [ ! -d "$STAGE_SVR/node_modules/opusscript" ]; then
    echo "  Installing Node production dependencies..."
    if [ -f "$STAGE_SVR/package-lock.json" ]; then
        (cd "$STAGE_SVR" && npm ci --omit=dev)
    else
        (cd "$STAGE_SVR" && npm install --omit=dev)
    fi
fi

# Bundle both arm64 and x64 native Node.js & cloudflared so postinstall selects the host Mac's native binary offline
fetch_node_arch() {
    local narch="$1"
    local tmp
    tmp="$(mktemp -d "${TMPDIR:-/tmp}/node_${narch}.XXXXXX")"
    curl -fSL --retry 3 "https://nodejs.org/dist/v22.12.0/node-v22.12.0-${narch}.tar.gz" | tar -xz -C "$tmp" --strip-components=1
    cp "$tmp/bin/node" "$STAGE_SVR/bin/node-${narch}"
    chmod +x "$STAGE_SVR/bin/node-${narch}"
    codesign --force --sign - "$STAGE_SVR/bin/node-${narch}"
    rm -rf "$tmp"
}

fetch_cf_arch() {
    local march="$1"
    local tmp
    tmp="$(mktemp -d "${TMPDIR:-/tmp}/cf_${march}.XXXXXX")"
    echo "  Fetching cloudflared (${march})..."
    curl -fSL --retry 3 --max-time 120 "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-${march}.tgz" | tar -xz -C "$tmp"
    if [ ! -s "$tmp/cloudflared" ]; then
        echo "ERROR: Missing cloudflared binary for ${march}!"
        rm -rf "$tmp"
        exit 1
    fi
    cp "$tmp/cloudflared" "$STAGE_SVR/bin/cloudflared-${march}"
    chmod +x "$STAGE_SVR/bin/cloudflared-${march}"
    codesign --force --sign - "$STAGE_SVR/bin/cloudflared-${march}"
    echo "  Bundled cloudflared (${march}): $(ls -lh "$STAGE_SVR/bin/cloudflared-${march}" | awk '{print $5}') — $(file "$STAGE_SVR/bin/cloudflared-${march}")"
    rm -rf "$tmp"
}

fetch_ffmpeg_arch() {
    local farch="$1"
    local tmp_gz
    local tmp_bin
    tmp_gz="$(mktemp "${TMPDIR:-/tmp}/ffmpeg_${farch}.XXXXXX.gz")"
    tmp_bin="$STAGE_SVR/bin/ffmpeg-${farch}"
    echo "  Fetching static ffmpeg (${farch})..."
    # NOTE: eugeneware/ffmpeg-static b6.1.1 asset names are ffmpeg-darwin-{arm64,x64}.gz (NOT darwin-{arch}!)
    curl -fSL --retry 3 --max-time 180 -o "$tmp_gz" \
        "https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-darwin-${farch}.gz"
    gzip -dc "$tmp_gz" > "$tmp_bin"
    rm -f "$tmp_gz"
    if [ ! -s "$tmp_bin" ]; then
        echo "ERROR: Decompressed ffmpeg (${farch}) is empty!"
        exit 1
    fi
    chmod +x "$tmp_bin"
    codesign --force --sign - "$tmp_bin"
    echo "  Bundled static ffmpeg (${farch}): $(ls -lh "$tmp_bin" | awk '{print $5}') — $(file "$tmp_bin")"
}

fetch_node_arch "darwin-arm64"
fetch_node_arch "darwin-x64"
fetch_cf_arch "arm64"
fetch_cf_arch "amd64"
fetch_ffmpeg_arch "arm64"
fetch_ffmpeg_arch "x64"

# 4. Create postinstall script (picks native node/cloudflared, trims unused arch, clears quarantine, resets AU cache)
cat > "$SCRIPTS_DIR/postinstall" << 'EOF'
#!/bin/bash
SVR_DIR="/Library/Application Support/SUN LO Bef Edition/server"
SVR_BIN="$SVR_DIR/bin"
HW_ARM64="$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)"
UNAME_ARCH="$(uname -m)"

if [ "$HW_ARM64" = "1" ] || [ "$UNAME_ARCH" = "arm64" ]; then
    [ -x "$SVR_BIN/node-darwin-arm64" ] && mv -f "$SVR_BIN/node-darwin-arm64" "$SVR_BIN/node"
    [ -x "$SVR_BIN/cloudflared-arm64" ] && mv -f "$SVR_BIN/cloudflared-arm64" "$SVR_BIN/cloudflared"
    [ -x "$SVR_BIN/ffmpeg-arm64" ] && mv -f "$SVR_BIN/ffmpeg-arm64" "$SVR_BIN/ffmpeg"
else
    [ -x "$SVR_BIN/node-darwin-x64" ] && mv -f "$SVR_BIN/node-darwin-x64" "$SVR_BIN/node"
    [ -x "$SVR_BIN/cloudflared-amd64" ] && mv -f "$SVR_BIN/cloudflared-amd64" "$SVR_BIN/cloudflared"
    [ -x "$SVR_BIN/ffmpeg-x64" ] && mv -f "$SVR_BIN/ffmpeg-x64" "$SVR_BIN/ffmpeg"
fi

# Clean up opposite-architecture binaries to save ~220 MB on user's Mac
rm -f "$SVR_BIN/node-darwin-arm64" "$SVR_BIN/node-darwin-x64" "$SVR_BIN/cloudflared-arm64" "$SVR_BIN/cloudflared-amd64" "$SVR_BIN/ffmpeg-arm64" "$SVR_BIN/ffmpeg-x64" 2>/dev/null || true

chmod +x "$SVR_BIN/node" "$SVR_BIN/cloudflared" "$SVR_BIN/ffmpeg" 2>/dev/null || true
chmod -R a+rX "$SVR_DIR" 2>/dev/null || true

for BUNDLE in \
    "/Library/Audio/Plug-Ins/VST3/SUN LO Bef Edition.vst3" \
    "/Library/Audio/Plug-Ins/Components/SUN LO Bef Edition.component" \
    "/Applications/SUN LO Bef Edition.app"; do
    if [ -d "$BUNDLE" ]; then
        xattr -cr "$BUNDLE" 2>/dev/null || true
        chmod -R a+rX "$BUNDLE" 2>/dev/null || true
        touch "$BUNDLE" 2>/dev/null || true
    fi
done
xattr -cr "/Library/Application Support/SUN LO Bef Edition" 2>/dev/null || true

# Stop any old background server/tunnel daemon from a previous install so v3.2.0 takes over immediately
pkill -f 'SUN LO Bef Edition/server/server.js' 2>/dev/null || true
pkill -f 'SUN LO/server/server.js' 2>/dev/null || true
pkill -f 'cloudflared.*127\.0\.0\.1:3000' 2>/dev/null || true
sleep 1

# Force CoreAudio to immediately discover SUN LO Audio Unit in Logic Pro, Ableton Live, & FL Studio
killall -9 AudioComponentRegistrar 2>/dev/null || true
exit 0
EOF
chmod +x "$SCRIPTS_DIR/postinstall"

# 5. Friendly macOS Installer.app wizard screens (Welcome + Conclusion)
cat > "$RES_DIR/Welcome.txt" << 'EOF'
Welcome to SUN LO (Model ST-1) — Bef Special Edition

This custom floral brushed-aluminum edition installs everything automatically in one click — no Terminal commands or developer tools needed.

Included in this installation:
• VST3 Plugin (/Library/Audio/Plug-Ins/VST3/SUN LO Bef Edition.vst3)
• Audio Unit Plugin (/Library/Audio/Plug-Ins/Components/SUN LO Bef Edition.component)
• Standalone App (/Applications/SUN LO Bef Edition.app)
• Studio 256k/320k Opus Audio Engine + Global Link Tunnel + Two-Way Talkback

Optimized for Apple Silicon (M5, M5 Pro, M4, M3, M2, M1) and Intel Macs (Universal 2).
EOF

cat > "$RES_DIR/Conclusion.txt" << 'EOF'
SUN LO — Bef Special Edition is installed and ready!

Where to find it in your DAW:
• Ableton Live: Preferences > Plug-Ins > Rescan (hold Option). Look under VST3 > Sun Lo or Audio Units > Sun Lo > SUN LO Bef Edition.
• Logic Pro: Audio FX > AU Plugins > Sun Lo > SUN LO Bef Edition > Stereo.
• FL Studio Mac: Options > Manage Plugins > Find Installed Plugins.
• Studio One: Effects > Sun Lo > SUN LO Bef Edition.
• Standalone App: Open "SUN LO Bef Edition" from your Applications folder.

Restart your DAW if it was open during installation.
EOF

cat > "$RES_DIR/distribution.xml" << EOF
<?xml version="1.0" encoding="utf-8"?>
<installer-gui-script minSpecVersion="2">
    <title>SUN LO — Bef Special Edition</title>
    <options customize="never" require-scripts="false" hostArchitectures="arm64,x86_64"/>
    <welcome file="Welcome.txt" mime-type="text/plain"/>
    <conclusion file="Conclusion.txt" mime-type="text/plain"/>
    <domains enable_localSystem="true"/>
    <choices-outline>
        <line choice="default">
            <line choice="com.sunlo.befedition.pkg"/>
        </line>
    </choices-outline>
    <choice id="default"/>
    <choice id="com.sunlo.befedition.pkg" visible="false">
        <pkg-ref id="com.sunlo.befedition.pkg"/>
    </choice>
    <pkg-ref id="com.sunlo.befedition.pkg" version="$VERSION" onConclusion="none">SUN_LO_Bef_Component.pkg</pkg-ref>
</installer-gui-script>
EOF

echo "[4/5] Building SUN_LO_Bef_Special_Edition_macOS_Installer.pkg wizard..."
pkgbuild \
    --root "$STAGE_DIR" \
    --scripts "$SCRIPTS_DIR" \
    --identifier "com.sunlo.befedition.pkg" \
    --version "$VERSION" \
    --install-location "/" \
    "$COMPONENT_PKG"

# Sign final product .pkg if a Developer ID Installer identity is supplied (optional)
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

# Optional Apple Notarization (auto-runs if Apple ID secrets are configured in GitHub Actions)
if [ -n "${DEVELOPER_ID_INSTALLER:-}" ] && [ -n "${APPLE_ID:-}" ] && [ -n "${APPLE_APP_PASSWORD:-}" ] && [ -n "${APPLE_TEAM_ID:-}" ]; then
    echo "  Submitting .pkg for Apple Notarization..."
    xcrun notarytool submit "$FINAL_PKG" \
        --apple-id "$APPLE_ID" \
        --password "$APPLE_APP_PASSWORD" \
        --team-id "$APPLE_TEAM_ID" \
        --wait
    xcrun stapler staple "$FINAL_PKG"
fi

echo "[5/5] Building SUN_LO_Bef_Special_Edition_macOS_Prebuilt.zip fallback..."
PRE_ZIP_DIR="$OUT_DIR/SUN_LO_Bef_Special_Edition_macOS_Prebuilt"
rm -rf "$PRE_ZIP_DIR"
mkdir -p "$PRE_ZIP_DIR/prebuilt" "$PRE_ZIP_DIR/macos"
ditto "$STAGE_DIR/Library/Audio/Plug-Ins/VST3/SUN LO Bef Edition.vst3" "$PRE_ZIP_DIR/prebuilt/SUN LO Bef Edition.vst3"
ditto "$STAGE_DIR/Library/Audio/Plug-Ins/Components/SUN LO Bef Edition.component" "$PRE_ZIP_DIR/prebuilt/SUN LO Bef Edition.component"
ditto "$STAGE_DIR/Applications/SUN LO Bef Edition.app" "$PRE_ZIP_DIR/prebuilt/SUN LO Bef Edition.app"
rsync -a \
    --exclude 'bin/node-*' \
    --exclude 'bin/cloudflared-*' \
    --exclude 'bin/ffmpeg-*' \
    --exclude '*.exe' \
    --exclude '.env' \
    --exclude 'public_tunnel_url.txt' \
    "$STAGE_SVR/" "$PRE_ZIP_DIR/server/"
cp "$ROOT_DIR/CMakeLists.txt" "$PRE_ZIP_DIR/CMakeLists.txt"
cp "$ROOT_DIR/HOW_TO_BUILD_MAC_INSTALLER.txt" "$PRE_ZIP_DIR/HOW_TO_BUILD_MAC_INSTALLER.txt" 2>/dev/null || true
(cd "$OUT_DIR" && ditto -c -k --sequesterRsrc --keepParent "SUN_LO_Bef_Special_Edition_macOS_Prebuilt" "SUN_LO_Bef_Special_Edition_macOS_Prebuilt.zip")

echo "=== DONE ==="
ls -lh "$FINAL_PKG" "$OUT_DIR/SUN_LO_Bef_Special_Edition_macOS_Prebuilt.zip"
