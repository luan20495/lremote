#!/bin/bash
# Builds LRemoteService.exe with MinGW-w64, on Linux or Windows: apps/desktop/service/build.sh <output folder>
set -e
O=$(mkdir -p "${1:?output folder}" && cd "$1" && pwd); cd "$(dirname "$0")"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
# Linux has both tools with a prefix only. GitHub's Windows machines have gcc with and without it, windres only without.
tool() { command -v "x86_64-w64-mingw32-$1" || command -v "$1" || { echo "MinGW-w64 is missing: no $1" >&2; exit 1; }; }
GCC=$(tool gcc); WINDRES=$(tool windres)
cp service.rc service.manifest service.ico "$T/"
(cd "$T" && "$WINDRES" service.rc -O coff -o service.res)
# Without a time stamp, so that the same source gives the same file and the app asks for an update only when something changed.
"$GCC" -Wl,--no-insert-timestamp -O2 -Wall -Wextra -Wno-missing-field-initializers -municode -mwindows -DUNICODE -D_UNICODE -D_WIN32_WINNT=0x0A00 -static -s service.c input.c check.c press.c common.c "$T/service.res" -o "$O/LRemoteService.exe" \
  -ladvapi32 -lshell32 -lole32 -luuid -luser32 -lbcrypt -lgdi32
