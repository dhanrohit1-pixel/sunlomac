#!/bin/bash
# ==============================================================================
#   SUN LO (Model ST-1) — macOS 1-Click Terminal Installer
# ==============================================================================

DIR="$(cd "$(dirname "$0")" && pwd)"
LOG_DIR="$HOME/Library/Logs"
LOG_FILE="$LOG_DIR/SUN_LO_Install.log"
mkdir -p "$LOG_DIR" >/dev/null 2>&1 || true

xattr -cr "$DIR" >/dev/null 2>&1 || true

STATUS=1
if [ -f "$DIR/macos/build_macos.sh" ]; then
    chmod +x "$DIR/macos/build_macos.sh" >/dev/null 2>&1 || true
    bash "$DIR/macos/build_macos.sh" 2>&1 | tee "$LOG_FILE"
    STATUS=${PIPESTATUS[0]}
elif [ -f "$DIR/build_macos.sh" ]; then
    chmod +x "$DIR/build_macos.sh" >/dev/null 2>&1 || true
    bash "$DIR/build_macos.sh" 2>&1 | tee "$LOG_FILE"
    STATUS=${PIPESTATUS[0]}
else
    echo "ERROR: Could not find build_macos.sh in $DIR or $DIR/macos"
fi

echo ""
if [ "$STATUS" -ne 0 ]; then
    echo "Installation stopped (exit code $STATUS). Full log: $LOG_FILE"
fi
if [ -t 0 ]; then
    read -r -p "Press [Return] key to close this window..."
fi
exit "$STATUS"
