# Lock screen probe

A small Windows program that answers one question on a real PC: can a LocalSystem helper see the Windows sign-in screen, draw on it, move the pointer and type into the password box? The design in [docs/WINDOWS-SERVICE.md](../../docs/WINDOWS-SERVICE.md) depends on the answer.

It runs with the highest rights, so read `probe.c` before trusting a binary. It is one file, about 600 lines.

## Build

On Linux with MinGW-w64 and ImageMagick:

```bash
tools/lock-probe/build.sh /tmp/probe           # the program for a real PC
TEST=1 tools/lock-probe/build.sh /tmp/probe-t  # a variant for Wine; never ship it
```

The Wine variant treats an ordinary window as the sign-in screen, because Wine has none.

## What it does

1. Asks for administrator rights, and waits for Enter.
2. Creates `C:\Program Files\LRemote Lock Test` and a temporary service, `LRemoteLockTest`, that is already marked for deletion while it runs.
3. Locks the screen. The service starts a helper in the console session.
4. The helper lifts the lock picture, compares screenshots in memory, shows a red sign, moves the pointer, and types three digits and deletes them, twice.
5. Prints the result, writes `ket-qua.txt` next to the program, and removes the service and the folder.

## What it never does

- Press Enter, so it causes no failed sign-in. Three digits, because a PIN has at least four and submits itself once complete.
- Save a picture, use the network, or stay on the PC.

## Reading the result

| Key | Meaning |
|---|---|
| `see` | The sign-in screen could be captured |
| `fast_capture` | Result code of the fast capture route; `0x00000000` is success |
| `sign` | The red sign was visible there |
| `mouse` | The pointer moved |
| `type_keys` | Key presses reached the password box |
| `type_text` | Text input reached the password box |

Run on 2026-12-24 on GitHub's Windows Server 2025 (build 26100.34034), where every answer is `yes` once the policy that asks for Ctrl+Alt+Del is off. Run it there again with the `Windows input` workflow and `probe`; `-DPICTURES` keeps what the helper saw. With Wine it reports `yes` for a password box that accepts input and `no` for a read-only one.
