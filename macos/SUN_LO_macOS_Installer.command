#!/bin/bash
DIR="$(cd "$(dirname "$0")" && pwd)"
LOG_DIR="$HOME/Library/Logs"
LOG_FILE="$LOG_DIR/SUN_LO_Install.log"
mkdir -p "$LOG_DIR" >/dev/null 2>&1 || true

xattr -cr "$DIR" >/dev/null 2>&1 || true
chmod +x "$DIR/build_macos.sh" >/dev/null 2>&1 || true
bash "$DIR/build_macos.sh" 2>&1 | tee "$LOG_FILE"
STATUS=${PIPESTATUS[0]}
echo ""
if [ "$STATUS" -ne 0 ]; then
    echo "Installation stopped (exit code $STATUS). Full log: $LOG_FILE"
fi
if [ -t 0 ]; then
    read -r -p "Press [Return] key to exit..."
fi
exit "$STATUS"
