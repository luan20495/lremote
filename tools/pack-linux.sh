#!/bin/bash
# Đóng gói bản THỬ, chưa ký, cho Windows và Mac ngay trên Linux: tools/pack-linux.sh win|mac-arm64|mac-x64
# Cần ~/pack: zips/ (electron chính thức), koffi/<hệ máy>, rc/bin/rcodesign, packager/, bin/wine. Bản phát hành thật thì build trên từng hệ máy bằng npm run dist:mac, dist:win.
set -e
P=${PACK:-$HOME/pack}; R=$(cd "$(dirname "$0")/.." && pwd); V=$(node -p "require('$R/apps/desktop/package.json').version"); E=$(node -p "require('$R/node_modules/electron/package.json').version")
mkdir -p "$P/out"
case $1 in
win)
  "$R/tools/stage.sh" win32-x64 "$P/koffi/win32-x64" "$P/stage-win"
  cd "$R/apps/desktop"
  PATH=$P/bin:$PATH npx electron-builder --win nsis --x64 -c.directories.app="$P/stage-win" -c.directories.output="$P/out-win" -c.electronVersion="$E" -c.npmRebuild=false > "$P/win.log" 2>&1 || { grep -m3 -iE "error|⨯" "$P/win.log"; exit 1; }
  # Trình duyệt hay đổi đuôi .exe tải về, nên gửi trong tệp zip.
  mv "$P/out-win/NoiDesk-$V-win-x64.exe" "$P/out/NoiDesk-$V-Cai-dat.exe"; rm -f "$P/out/NoiDesk-$V-Windows.zip"
  (cd "$P/out" && zip -q0 "NoiDesk-$V-Windows.zip" "NoiDesk-$V-Cai-dat.exe" && rm "NoiDesk-$V-Cai-dat.exe") ;;
mac-*)
  A=${1#mac-}; "$R/tools/stage.sh" darwin-$A "$P/koffi/darwin-$A" "$P/stage-mac-$A"; cd "$P"
  packager/node_modules/.bin/electron-packager stage-mac-$A NoiDesk --platform=darwin --arch=$A --electron-version="$E" --electron-zip-dir="$P/zips" --app-bundle-id=com.noidesk.app \
    --icon="$R/apps/desktop/build/icon.icns" --app-category-type=public.app-category.utilities --extend-info=ext.plist --asar.unpack='{**/*.node,**/pglite/dist/**}' --no-prune --overwrite --out=out-mac >/dev/null 2>&1
  APP=out-mac/NoiDesk-darwin-$A/NoiDesk.app
  rc/bin/rcodesign sign "$APP" > sign-$A.log 2>&1
  N=$([ $A = arm64 ] && echo AppleSilicon || echo Intel); Z="$P/out/NoiDesk-$V-Mac-$N.zip"; rm -f "$Z"; (cd "$(dirname "$APP")" && zip -qry "$Z" NoiDesk.app) ;;
esac
ls -la "$P/out"
