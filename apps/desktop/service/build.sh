#!/bin/bash
# Builds LRemoteService.exe with MinGW-w64, on Linux or Windows: apps/desktop/service/build.sh <output folder>
set -e
O=$(mkdir -p "${1:?output folder}" && cd "$1" && pwd); cd "$(dirname "$0")"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
# Linux has both tools with a prefix only. GitHub's Windows machines have gcc with and without it, windres only without.
tool() { command -v "x86_64-w64-mingw32-$1" || command -v "$1" || { echo "MinGW-w64 is missing: no $1" >&2; exit 1; }; }
GCC=$(tool gcc); WINDRES=$(tool windres); DLLTOOL=$(tool dlltool)
cp service.rc service.manifest service.ico "$T/"
(cd "$T" && "$WINDRES" service.rc -O coff -o service.res)
# These load on their first use and not at the start: user32.dll ends a program that has no window station, and the
# gatekeeper runs as an account that may not use the person's. The linker names any function that is missing here.
later() {
  { echo "LIBRARY $1.dll"; echo EXPORTS; tr ' ' '\n' <<< "$2"; } > "$T/$1.def"
  "$DLLTOOL" -d "$T/$1.def" -D "$1.dll" --output-delaylib "$T/lib$1-later.a" --temp-prefix "$T/$1"
}
later user32 "BeginPaint CharUpperW CloseDesktop CreateWindowExW DefWindowProcW DispatchMessageW DrawIconEx DrawTextW EndPaint GetClientRect GetCursorInfo GetDC GetDpiForSystem GetIconInfo GetMessageW GetMonitorInfoW GetSystemMetrics GetThreadDesktop GetUserObjectInformationW GetWindow InvalidateRect IsWindowVisible LoadCursorW MonitorFromRect OpenInputDesktop PostMessageW PostQuitMessage RegisterClassW ReleaseDC SendInput SetProcessDpiAwarenessContext SetThreadDesktop SetWindowPos ShowWindow UpdateWindow"
later gdi32 "BitBlt CreateCompatibleDC CreateDIBSection CreateFontW CreateSolidBrush DeleteDC DeleteObject GdiFlush GetDeviceCaps SelectObject SetBkMode SetTextColor"
later shell32 "SHGetKnownFolderPath ShellExecuteExW"
later ole32 CoInitializeEx
# Without a time stamp, so that the same source gives the same file and the app asks for an update only when something changed.
"$GCC" -Wl,--no-insert-timestamp -O2 -Wall -Wextra -Wno-missing-field-initializers -municode -mwindows -DUNICODE -D_UNICODE -D_WIN32_WINNT=0x0A00 -static -s service.c input.c check.c press.c common.c "$T/service.res" -o "$O/LRemoteService.exe" \
  -L"$T" -luser32-later -lgdi32-later -lshell32-later -lole32-later -ldelayimp -ladvapi32 -luuid
