#!/bin/sh
# Builds the helper app into ~/Applications. macOS ties Screen Recording and Accessibility to its signature,
# and an ad-hoc signature changes with every build, so a rebuild has to be approved again in System
# Settings > Privacy & Security. Build once; everything it does is set by arguments.
set -e
here=$(cd "$(dirname "$0")" && pwd)
app="$HOME/Applications/Hyperpointer Measure.app"
mkdir -p "$app/Contents/MacOS"
cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>dev.hyperpointer.measure</string>
<key>CFBundleName</key><string>Hyperpointer Measure</string>
<key>CFBundleExecutable</key><string>Measure</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSUIElement</key><true/>
<key>NSScreenCaptureUsageDescription</key><string>Records the rig to measure how far each marker sits from the hand.</string>
</dict></plist>
PLIST
swiftc -O -swift-version 5 -o "$app/Contents/MacOS/Measure" "$here/Measure.swift"
codesign -s - --force --deep "$app"
echo "built $app — grant it Screen Recording and Accessibility, then run.sh"
