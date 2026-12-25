#!/bin/bash
# Packages unsigned TEST builds for Windows and Mac on Linux: tools/pack-linux.sh win|mac-arm64|mac-x64
# Needs ~/pack: zips/ (official electron), koffi/<platform>, rc/bin/rcodesign, packager/, bin/wine. Real releases are built on each system with npm run dist:mac and dist:win.
set -e
P=${PACK:-$HOME/pack}; R=$(cd "$(dirname "$0")/.." && pwd); V=$(node -p "require('$R/apps/desktop/package.json').version"); E=$(node -p "require('$R/node_modules/electron/package.json').version")
mkdir -p "$P/out"
case $1 in
win)
  "$R/tools/stage.sh" win32-x64 "$P/koffi/win32-x64" "$P/stage-win"
  "$R/apps/desktop/service/build.sh" "$R/apps/desktop/native"
  cd "$R/apps/desktop"
  PATH=$P/bin:$PATH npx electron-builder --win nsis --x64 -c.directories.app="$P/stage-win" -c.directories.output="$P/out-win" -c.electronVersion="$E" -c.npmRebuild=false > "$P/win.log" 2>&1 || { grep -m3 -iE "error|⨯" "$P/win.log"; exit 1; }
  # Browsers sometimes rename a downloaded .exe, so ship it inside a zip.
  mv "$P/out-win/LRemote-$V-win-x64.exe" "$P/out/LRemote-$V-Setup.exe"; rm -f "$P/out/LRemote-$V-Windows.zip"
  (cd "$P/out" && zip -q0 "LRemote-$V-Windows.zip" "LRemote-$V-Setup.exe" && rm "LRemote-$V-Setup.exe") ;;
mac-*)
  A=${1#mac-}; "$R/tools/stage.sh" darwin-$A "$P/koffi/darwin-$A" "$P/stage-mac-$A"; cd "$P"
  packager/node_modules/.bin/electron-packager stage-mac-$A LRemote --platform=darwin --arch=$A --electron-version="$E" --electron-zip-dir="$P/zips" --app-bundle-id=uk.toolsmcp.lremote \
    --icon="$R/apps/desktop/build/icon.icns" --app-category-type=public.app-category.utilities --extend-info=ext.plist --asar.unpack='{**/*.node,**/pglite/dist/**}' --no-prune --overwrite --out=out-mac >/dev/null 2>&1
  APP=out-mac/LRemote-darwin-$A/LRemote.app
  node "$R/tools/mac-fuses.mjs" "$P/$APP"
  rc/bin/rcodesign sign "$APP" > sign-$A.log 2>&1
  N=$([ $A = arm64 ] && echo AppleSilicon || echo Intel); Z="$P/out/LRemote-$V-Mac-$N.zip"; rm -f "$Z"; (cd "$(dirname "$APP")" && zip -qry "$Z" LRemote.app) ;;
esac
ls -la "$P/out"
