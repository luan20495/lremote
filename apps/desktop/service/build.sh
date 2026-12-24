#!/bin/bash
# Builds LRemoteService.exe with MinGW-w64, on Linux or Windows: apps/desktop/service/build.sh <output folder>
set -e
O=$(mkdir -p "${1:?output folder}" && cd "$1" && pwd); cd "$(dirname "$0")"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
P=x86_64-w64-mingw32-; command -v ${P}gcc >/dev/null || P=
cp service.rc service.manifest service.ico "$T/"
(cd "$T" && ${P}windres service.rc -O coff -o service.res)
${P}gcc -O2 -Wall -Wextra -Wno-missing-field-initializers -municode -mwindows -DUNICODE -D_UNICODE -D_WIN32_WINNT=0x0A00 -static -s service.c "$T/service.res" -o "$O/LRemoteService.exe" \
  -ladvapi32 -lshell32 -lole32 -luuid -luser32 -lbcrypt
