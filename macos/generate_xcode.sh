#!/usr/bin/env bash
# ==============================================================================
#   SUN LO (Model ST-1) — Xcode Project Generator for Apple Silicon M5 / macOS
# ==============================================================================

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
XCODE_DIR="$ROOT_DIR/build-xcode"

echo "=================================================================="
echo "   Generating Xcode Project for Apple Silicon (M5 / M5 Pro / ARM64)..."
echo "=================================================================="

mkdir -p "$XCODE_DIR"

cmake -S "$ROOT_DIR" -B "$XCODE_DIR" -G Xcode \
    -DCMAKE_OSX_ARCHITECTURES="arm64;x86_64" \
    -DCMAKE_OSX_DEPLOYMENT_TARGET="11.0"

echo ""
echo "✅ SUCCESS! Opening Xcode project..."
open "$XCODE_DIR/MasterStreamerSystem.xcodeproj"
