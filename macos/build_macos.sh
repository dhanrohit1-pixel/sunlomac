#!/usr/bin/env bash
# ==============================================================================
#   SUN LO (Model ST-1) — macOS Seamless Universal Auto-Installer
#   Supports Apple Silicon (M1–M5 Pro) & Intel x86_64
#   Installs: VST3, Audio Unit (AU .component), Standalone (.app), & Local Server
#   Compatible with macOS Bash 3.2+
# ==============================================================================

set -e
set -o pipefail

LOG_DIR="$HOME/Library/Logs"
LOG_FILE="$LOG_DIR/SUN_LO_Install.log"
mkdir -p "$LOG_DIR" >/dev/null 2>&1 || true

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [ -f "$SCRIPT_DIR/CMakeLists.txt" ]; then
    ROOT_DIR="$SCRIPT_DIR"
elif [ -f "$SCRIPT_DIR/../CMakeLists.txt" ]; then
    ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
else
    echo "ERROR: Could not locate CMakeLists.txt next to $SCRIPT_DIR"
    exit 1
fi

USER_SUPPORT="$HOME/Library/Application Support/SUN LO"
CACHE_DIR="$USER_SUPPORT/cache"
mkdir -p "$USER_SUPPORT" "$CACHE_DIR"

# Detect real Apple Silicon accurately even when Terminal runs under Rosetta
HW_ARM64="$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)"
UNAME_ARCH="$(uname -m)"
if [ "$HW_ARM64" = "1" ] || [ "$UNAME_ARCH" = "arm64" ]; then
    IS_APPLE_SILICON=1
    HOST_ARCH="arm64"
    HOST_LABEL="Apple Silicon (M-Series arm64)"
else
    IS_APPLE_SILICON=0
    HOST_ARCH="x86_64"
    HOST_LABEL="Intel (x86_64)"
fi

echo "=================================================================="
echo "          SUN LO (Model ST-1) — STUDIO MASTER BROADCASTER"
echo "              macOS Universal Seamless Auto-Installer"
echo "=================================================================="
echo "  Project Root: $ROOT_DIR"
echo "  Hardware:     $HOST_LABEL"
echo "  macOS:        $(sw_vers -productVersion 2>/dev/null || echo unknown)"
echo "  Install Log:  $LOG_FILE"
echo "=================================================================="
echo ""

# Clean helper to handle unexpected errors visibly with log hint
on_error() {
    local code=$?
    echo ""
    echo "=================================================================="
    echo "  INSTALLATION STOPPED (Exit code: $code)"
    echo "  Log saved to: $LOG_FILE"
    echo "  Send that log file if you need help troubleshooting."
    echo "=================================================================="
    osascript -e "display dialog \"SUN LO installation stopped (code $code).\n\nPlease check or share:\n$LOG_FILE\" with title \"SUN LO — Install Notice\" buttons {\"OK\"} default button \"OK\" with icon caution" >/dev/null 2>&1 || true
    exit "$code"
}
trap on_error ERR

# Helper: verify Xcode Command Line Tools are genuinely usable (not /usr/bin stubs)
has_dev_tools() {
    xcode-select -p >/dev/null 2>&1 \
        && xcrun --find clang++ >/dev/null 2>&1 \
        && xcrun --find make >/dev/null 2>&1 \
        && xcrun --show-sdk-path >/dev/null 2>&1
}

# Helper: download & extract a tarball reliably with retries
download_tarball() {
    local url="$1"
    local dest="$2"
    local strip="$3"
    local tmp_file
    tmp_file="$(mktemp "${TMPDIR:-/tmp}/sunlo_dl.XXXXXX.tar.gz")"
    if curl -fSL --retry 3 --retry-delay 2 --connect-timeout 20 -o "$tmp_file" "$url"; then
        mkdir -p "$dest"
        if tar -xzf "$tmp_file" -C "$dest" --strip-components="$strip"; then
            rm -f "$tmp_file"
            return 0
        fi
    fi
    rm -f "$tmp_file"
    return 1
}

# 1. Clear macOS Quarantine & AppleDouble metadata inside the extracted folder
echo "[1/7] Removing macOS quarantine security flags..."
xattr -cr "$ROOT_DIR" >/dev/null 2>&1 || true
find "$ROOT_DIR" -name '._*' -delete >/dev/null 2>&1 || true

# Check if prebuilt macOS bundles are already included (instant 5-second install!)
PREBUILT_DIR="$ROOT_DIR/prebuilt"
USE_PREBUILT=0
if [ -d "$PREBUILT_DIR/SUN LO.vst3" ] && [ -d "$PREBUILT_DIR/SUN LO.component" ]; then
    USE_PREBUILT=1
    echo "[2/7] Prebuilt macOS plugins detected! Skipping compilation (instant install)."
    echo "[3/7] Skipping CMake setup..."
    echo "[4/7] Skipping CMake configure..."
    echo "[5/7] Skipping C++ compilation..."
    VST3_BUNDLE="$PREBUILT_DIR/SUN LO.vst3"
    AU_BUNDLE="$PREBUILT_DIR/SUN LO.component"
    APP_BUNDLE=""
    [ -d "$PREBUILT_DIR/SUN LO.app" ] && APP_BUNDLE="$PREBUILT_DIR/SUN LO.app"
fi

if [ "$USE_PREBUILT" -eq 0 ]; then
    # 2. Check / Install Apple Command Line Developer Tools — WAIT seamlessly instead of exiting!
    echo "[2/7] Checking Apple Developer Tools & macOS SDK..."
    if ! has_dev_tools; then
        # First check if full Xcode exists with unaccepted license
        if xcode-select -p >/dev/null 2>&1 && ! xcrun --show-sdk-path >/dev/null 2>&1; then
            echo "      Xcode SDK is not accessible yet (license may need to be accepted)."
            echo "      Run: sudo xcodebuild -license accept  — or open Xcode once."
        fi

        echo "      Apple Command Line Developer Tools are needed for the one-time plugin build."
        echo "      Launching Apple's official installer popup..."
        osascript -e 'display dialog "One-time setup:\n\nApple Command Line Developer Tools (free from Apple) are needed to compile SUN LO natively for your Mac.\n\nClick OK, then click \"Install\" on Apple'\''s popup. This installer will WAIT automatically and finish installing SUN LO once Apple'\''s download completes!" with title "SUN LO — One-Time Setup" buttons {"OK"} default button "OK" with icon note' >/dev/null 2>&1 || true
        xcode-select --install >/dev/null 2>&1 || true

        echo "      Waiting for Apple Command Line Tools to finish installing (up to 20 min)..."
        echo "      (Leave this window open — setup will resume automatically!)"
        MAX_WAIT=240 # 240 * 5s = 20 minutes
        WAITED=0
        while ! has_dev_tools; do
            WAITED=$((WAITED + 1))
            if [ "$WAITED" -ge "$MAX_WAIT" ]; then
                echo ""
                echo "ERROR: Timed out waiting for Apple Command Line Developer Tools."
                echo "Once Apple's installer finishes, just run this installer again!"
                exit 1
            fi
            if [ $((WAITED % 6)) -eq 0 ]; then
                echo "      Still waiting for Apple Command Line Tools... ($((WAITED * 5))s elapsed)"
            fi
            sleep 5
        done
        echo "      Apple Command Line Tools installed! Resuming automatically..."
    fi
    echo "      SDK: $(xcrun --show-sdk-path)"

    # 3. Provision Portable Universal CMake in user-owned cache (never fails on /tmp perms)
    echo "[3/7] Checking CMake build tool..."
    if ! command -v cmake >/dev/null 2>&1; then
        CMAKE_DIR="$CACHE_DIR/cmake-3.31.1"
        CMAKE_BIN="$CMAKE_DIR/CMake.app/Contents/bin/cmake"
        if [ ! -x "$CMAKE_BIN" ]; then
            echo "      Downloading portable universal CMake (one-time)..."
            rm -rf "$CMAKE_DIR"
            download_tarball "https://github.com/Kitware/CMake/releases/download/v3.31.1/cmake-3.31.1-macos-universal.tar.gz" "$CMAKE_DIR" 1
            xattr -cr "$CMAKE_DIR" >/dev/null 2>&1 || true
        fi
        export PATH="$CMAKE_DIR/CMake.app/Contents/bin:$PATH"
    fi
    echo "      Using CMake: $(cmake --version | head -n 1)"

    # 4. Pre-cache JUCE 8.0.3 via HTTPS tarball (faster & works even without git!)
    echo "[4/7] Preparing JUCE 8.0.3 framework & configuring Release build..."
    JUCE_CACHE_DIR="$CACHE_DIR/JUCE-8.0.3"
    CMAKE_JUCE_ARGS=""
    if [ ! -f "$JUCE_CACHE_DIR/CMakeLists.txt" ]; then
        echo "      Downloading JUCE 8.0.3 SDK archive (one-time)..."
        rm -rf "$JUCE_CACHE_DIR"
        if download_tarball "https://github.com/juce-framework/JUCE/archive/refs/tags/8.0.3.tar.gz" "$JUCE_CACHE_DIR" 1; then
            echo "      JUCE 8.0.3 cached cleanly."
        else
            echo "      Tarball download failed; will fall back to CMake FetchContent."
            rm -rf "$JUCE_CACHE_DIR"
        fi
    fi
    if [ -f "$JUCE_CACHE_DIR/CMakeLists.txt" ]; then
        CMAKE_JUCE_ARGS="-DFETCHCONTENT_SOURCE_DIR_JUCE=$JUCE_CACHE_DIR"
    fi

    BUILD_DIR="$ROOT_DIR/build-macos"
    mkdir -p "$BUILD_DIR"
    # Clear only CMakeCache.txt so updated architectures/plugin IDs always take effect
    rm -f "$BUILD_DIR/CMakeCache.txt"

    NCPU="$(sysctl -n hw.ncpu 2>/dev/null || echo 4)"
    OSX_ARCH="arm64;x86_64"
    BUILD_OK=0

    configure_and_build() {
        local arch_arg="$1"
        echo "      Configuring Release build (arch: $arch_arg)..."
        if [ -n "$CMAKE_JUCE_ARGS" ]; then
            cmake -S "$ROOT_DIR" -B "$BUILD_DIR" \
                -G "Unix Makefiles" \
                -DCMAKE_BUILD_TYPE=Release \
                -DCMAKE_OSX_ARCHITECTURES="$arch_arg" \
                -DCMAKE_OSX_DEPLOYMENT_TARGET="11.0" \
                "$CMAKE_JUCE_ARGS" || return 1
        else
            cmake -S "$ROOT_DIR" -B "$BUILD_DIR" \
                -G "Unix Makefiles" \
                -DCMAKE_BUILD_TYPE=Release \
                -DCMAKE_OSX_ARCHITECTURES="$arch_arg" \
                -DCMAKE_OSX_DEPLOYMENT_TARGET="11.0" || return 1
        fi

        echo "[5/7] Compiling VST3, Audio Unit (AU), and Standalone ($arch_arg, $NCPU cores)..."
        cmake --build "$BUILD_DIR" --config Release --parallel "$NCPU" || return 1
    }

    # Attempt 1: Universal 2 (arm64 + x86_64) for Native & Rosetta DAWs
    echo "      Building Universal 2 (arm64 + x86_64) for Native & Rosetta DAWs..."
    if configure_and_build "$OSX_ARCH"; then
        BUILD_OK=1
    else
        echo ""
        echo "      Universal build hit an issue — retrying with clean cache & native architecture ($HOST_ARCH)..."
        rm -rf "$BUILD_DIR/CMakeCache.txt" "$BUILD_DIR/CMakeFiles" "$BUILD_DIR/_deps"
        if configure_and_build "$HOST_ARCH"; then
            BUILD_OK=1
            echo "      Note: Built native $HOST_ARCH plugins successfully."
        fi
    fi

    if [ "$BUILD_OK" -ne 1 ]; then
        echo "ERROR: C++ plugin build failed. See $LOG_FILE for compiler details."
        exit 1
    fi

    ARTEFACTS_DIR="$BUILD_DIR/plugin/MasterStreamer_artefacts/Release"

    find_built_bundle() {
        local expected="$1"
        local name="$2"
        if [ -d "$expected" ]; then
            echo "$expected"
            return 0
        fi
        find "$BUILD_DIR/plugin" -maxdepth 6 -name "$name" -type d 2>/dev/null | head -n 1
    }

    VST3_BUNDLE="$(find_built_bundle "$ARTEFACTS_DIR/VST3/SUN LO.vst3" "SUN LO.vst3")"
    AU_BUNDLE="$(find_built_bundle "$ARTEFACTS_DIR/AU/SUN LO.component" "SUN LO.component")"
    APP_BUNDLE="$(find_built_bundle "$ARTEFACTS_DIR/Standalone/SUN LO.app" "SUN LO.app")"
fi

# 6. Provision Runtime Helpers (Server, Standalone Node.js, Cloudflared, optional FFmpeg)
echo "[6/7] Installing SUN LO runtime server & macOS tunnel engine..."
if [ -d "$ROOT_DIR/server" ]; then
    rm -rf "$USER_SUPPORT/server"
    ditto "$ROOT_DIR/server" "$USER_SUPPORT/server"
    rm -f "$USER_SUPPORT/server/bin/"*.exe >/dev/null 2>&1 || true
    mkdir -p "$USER_SUPPORT/server/bin"

    # Record any shell-discovered node as secondary fallback
    SYS_NODE="$(command -v node 2>/dev/null || true)"
    [ -z "$SYS_NODE" ] && [ -x "/opt/homebrew/bin/node" ] && SYS_NODE="/opt/homebrew/bin/node"
    [ -z "$SYS_NODE" ] && [ -x "/usr/local/bin/node" ] && SYS_NODE="/usr/local/bin/node"
    [ -n "$SYS_NODE" ] && printf "%s" "$SYS_NODE" > "$USER_SUPPORT/server/node_path.txt"

    # Provision guaranteed standalone Node.js binary so GUI DAWs (FL Studio, Ableton, Logic)
    # never depend on shell PATH (NVM/Volta/Homebrew) to launch server.js
    if [ "$IS_APPLE_SILICON" -eq 1 ]; then
        NODE_ARCH="darwin-arm64"
        CF_URL="https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-arm64.tgz"
    else
        NODE_ARCH="darwin-x64"
        CF_URL="https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-amd64.tgz"
    fi

    NODE_CACHE_BIN="$CACHE_DIR/node-v22.12.0-${NODE_ARCH}"
    if [ ! -x "$NODE_CACHE_BIN" ]; then
        echo "      Provisioning portable macOS Node.js runtime (${NODE_ARCH})..."
        NODE_TMP="$(mktemp -d "${TMPDIR:-/tmp}/sunlo_node.XXXXXX")"
        if download_tarball "https://nodejs.org/dist/v22.12.0/node-v22.12.0-${NODE_ARCH}.tar.gz" "$NODE_TMP" 1; then
            if [ -f "$NODE_TMP/bin/node" ]; then
                cp "$NODE_TMP/bin/node" "$NODE_CACHE_BIN"
                chmod +x "$NODE_CACHE_BIN"
            fi
        fi
        rm -rf "$NODE_TMP"
    fi
    if [ -x "$NODE_CACHE_BIN" ]; then
        cp "$NODE_CACHE_BIN" "$USER_SUPPORT/server/bin/node"
        chmod +x "$USER_SUPPORT/server/bin/node"
        codesign --force --sign - "$USER_SUPPORT/server/bin/node" >/dev/null 2>&1 || true
    elif [ -z "$SYS_NODE" ]; then
        echo "      WARNING: Node.js could not be downloaded and was not found on PATH."
        echo "      Install Node.js from https://nodejs.org so the plugin console UI can launch."
    fi

    # Provision native macOS cloudflared tunnel engine (cached)
    CF_CACHE_BIN="$CACHE_DIR/cloudflared-${NODE_ARCH}"
    if [ ! -x "$CF_CACHE_BIN" ]; then
        echo "      Downloading macOS cloudflared tunnel engine..."
        CF_TMP="$(mktemp -d "${TMPDIR:-/tmp}/sunlo_cf.XXXXXX")"
        if curl -fSL --retry 2 --connect-timeout 15 "$CF_URL" | tar -xz -C "$CF_TMP" 2>/dev/null; then
            if [ -f "$CF_TMP/cloudflared" ]; then
                cp "$CF_TMP/cloudflared" "$CF_CACHE_BIN"
                chmod +x "$CF_CACHE_BIN"
            fi
        fi
        rm -rf "$CF_TMP"
    fi
    if [ -x "$CF_CACHE_BIN" ]; then
        cp "$CF_CACHE_BIN" "$USER_SUPPORT/server/bin/cloudflared"
        chmod +x "$USER_SUPPORT/server/bin/cloudflared"
        codesign --force --sign - "$USER_SUPPORT/server/bin/cloudflared" >/dev/null 2>&1 || true
    fi

    # Optional: install ffmpeg via Homebrew without slow auto-update
    if ! command -v ffmpeg >/dev/null 2>&1 && [ ! -x "/opt/homebrew/bin/ffmpeg" ] && [ ! -x "/usr/local/bin/ffmpeg" ]; then
        if command -v brew >/dev/null 2>&1; then
            echo "      Installing optional ffmpeg via Homebrew for compressed remote audio..."
            HOMEBREW_NO_AUTO_UPDATE=1 brew install ffmpeg >/dev/null 2>&1 || true
        fi
    fi

    xattr -cr "$USER_SUPPORT/server" >/dev/null 2>&1 || true
    find "$USER_SUPPORT/server" -name '._*' -delete >/dev/null 2>&1 || true
fi

# 7. Install VST3, AU (.component), and Standalone (.app) cleanly (NEVER embed node/cloudflared inside .vst3/.component!)
echo "[7/7] Installing & verifying plugins in macOS Audio Plug-Ins folders..."

if [ -z "$VST3_BUNDLE" ] || [ ! -d "$VST3_BUNDLE" ]; then
    echo "ERROR: Built VST3 bundle 'SUN LO.vst3' was not found!"
    exit 1
fi
if [ -z "$AU_BUNDLE" ] || [ ! -d "$AU_BUNDLE" ]; then
    echo "ERROR: Built Audio Unit bundle 'SUN LO.component' was not found!"
    exit 1
fi

install_and_sign_bundle() {
    local src="$1"
    local dest="$2"
    local label="$3"
    local dest_dir
    dest_dir="$(dirname "$dest")"
    mkdir -p "$dest_dir"
    rm -rf "$dest"
    ditto "$src" "$dest"
    # Keep plugin bundles pure (remove any stale embedded server binaries that break Apple codesign)
    rm -rf "$dest/Contents/Resources/server"
    find "$dest" -name '._*' -delete >/dev/null 2>&1 || true
    xattr -cr "$dest" >/dev/null 2>&1 || true
    chmod -R u+rwX,go+rX "$dest"
    if [ -f "$dest/Contents/MacOS/SUN LO" ]; then
        chmod +x "$dest/Contents/MacOS/SUN LO"
    fi
    touch "$dest"
    codesign --force --deep --sign - "$dest"
    codesign --verify --deep --strict --verbose=2 "$dest"
    local archs
    archs="$(lipo -info "$dest/Contents/MacOS/SUN LO" 2>/dev/null || echo "unknown")"
    echo "      Installed $label: $dest"
    echo "        Architectures: $archs"
}

USER_VST3="$HOME/Library/Audio/Plug-Ins/VST3"
USER_AU="$HOME/Library/Audio/Plug-Ins/Components"
install_and_sign_bundle "$VST3_BUNDLE" "$USER_VST3/SUN LO.vst3" "VST3"
install_and_sign_bundle "$AU_BUNDLE" "$USER_AU/SUN LO.component" "Audio Unit"

# Mirror into /Library/Audio/Plug-Ins when writable without prompting for admin password
SYS_VST3="/Library/Audio/Plug-Ins/VST3"
SYS_AU="/Library/Audio/Plug-Ins/Components"
if [ -d "$SYS_VST3" ] && [ -w "$SYS_VST3" ]; then
    install_and_sign_bundle "$VST3_BUNDLE" "$SYS_VST3/SUN LO.vst3" "System VST3" || true
fi
if [ -d "$SYS_AU" ] && [ -w "$SYS_AU" ]; then
    install_and_sign_bundle "$AU_BUNDLE" "$SYS_AU/SUN LO.component" "System AU" || true
fi

APP_INSTALLED=""
if [ -n "$APP_BUNDLE" ] && [ -d "$APP_BUNDLE" ]; then
    APP_TARGET="/Applications"
    if [ ! -w "/Applications" ]; then
        APP_TARGET="$HOME/Applications"
    fi
    install_and_sign_bundle "$APP_BUNDLE" "$APP_TARGET/SUN LO.app" "Standalone"
    APP_INSTALLED="$APP_TARGET/SUN LO.app"
fi

# Reset CoreAudio AudioComponent cache so Logic Pro, Ableton Live, & FL Studio detect updated AU immediately
killall -9 AudioComponentRegistrar >/dev/null 2>&1 || true
sleep 1

echo ""
echo "Running Apple Audio Unit validation (auval -v aufx St1a SnLo)..."
if command -v auval >/dev/null 2>&1; then
    auval -v aufx St1a SnLo || echo "WARNING: auval reported a notice (check $LOG_FILE). VST3 is unaffected."
fi

echo ""
echo "=================================================================="
echo "  INSTALLATION COMPLETE! SUN LO is ready on your Mac."
echo "=================================================================="
echo "  Installed bundles:"
echo "  • VST3:       $USER_VST3/SUN LO.vst3"
echo "  • Audio Unit: $USER_AU/SUN LO.component"
[ -n "$APP_INSTALLED" ] && echo "  • Standalone: $APP_INSTALLED"
echo "  • Server:     $USER_SUPPORT/server"
echo "  • Log:        $LOG_FILE"
echo ""
echo "  In Ableton Live (Mac):"
echo "  1. Open Settings / Preferences > Plug-Ins"
echo "  2. Enable 'Use Audio Units v2' AND 'Use VST3 Plug-In System Folders'"
echo "  3. Hold Option (⌥) and click 'Rescan' to clear any old scan cache"
echo "  4. Find SUN LO under Plug-Ins > VST3 > Sun Lo  OR  Audio Units > Sun Lo"
echo ""
echo "  Other DAWs:"
echo "  • Logic Pro:       Audio FX > AU Plugins > Sun Lo > SUN LO"
echo "  • FL Studio Mac:   Options > Manage Plugins > Find Installed Plugins"
echo "  • Studio One:      Effects > Sun Lo > SUN LO"
echo "=================================================================="

osascript -e 'display dialog "SUN LO (Model ST-1) Installed Successfully!\n\nYour plugins are ready in:\n• Ableton Live (Hold Option + Rescan in Plug-Ins)\n• Logic Pro (Audio FX > AU Plugins > Sun Lo > SUN LO)\n• FL Studio Mac (Manage Plugins > Find Installed)\n• Studio One (Effects > Sun Lo > SUN LO)\n• Standalone App (SUN LO.app in Applications)" with title "SUN LO — Installation Complete" buttons {"Done"} default button "Done" with icon note' >/dev/null 2>&1 || true
