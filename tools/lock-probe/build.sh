#!/bin/bash
# Builds the lock screen probe with MinGW: tools/lock-probe/build.sh <output folder>
# TEST=1 builds a variant for Wine that treats an ordinary window as the sign-in screen. Never ship that one.
set -e
cd "$(dirname "$0")"; O=${1:?output folder}; mkdir -p "$O"
CC=x86_64-w64-mingw32-gcc
convert ../../brand/icon-rounded.png -define icon:auto-resize=256,48,32,16 "$O/probe.ico"
cp probe.rc probe.manifest "$O/"
[ -n "$TEST" ] && sed -i 's/requireAdministrator/asInvoker/' "$O/probe.manifest"
(cd "$O" && x86_64-w64-mingw32-windres probe.rc -O coff -o probe.res)
DEF='-DSECURE_DESKTOP=L\"Winlogon\" -DLOCK=LockWorkStation'
[ -n "$TEST" ] && DEF='-DSECURE_DESKTOP=L\"Default\" "-DLOCK()=TRUE"'
eval $CC -O2 -Wall -Wextra -municode -DUNICODE -D_UNICODE -static -s $DEF probe.c '"$O/probe.res"' -o '"$O/LRemote-lock-test.exe"' -lgdi32 -luser32 -ladvapi32 -lwtsapi32 -ld3d11 -ldxgi
rm -f "$O"/probe.{ico,rc,manifest,res}
