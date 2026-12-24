# Windows service

Status, 2026-12-24: the product owner agreed to a service, and the server part (0.1.9) and control of administrator windows (0.1.11) are built. They are two separate services, each with its own switch, off by default. The lock screen part is a design and waits for the [probe](../tools/lock-probe/README.md) to run on a real PC.

## The server at boot (built)

Turned off by default. In Settings, the person at the PC presses **Bật tự chạy** ("run by itself"); Windows asks for administrator rights once. From then on the server runs from the moment the PC starts. The PC itself can still be controlled only after someone signs in.

| Piece | Where | Rights |
|---|---|---|
| `LRemoteService.exe on, off, update, config` | `apps/desktop/service/service.c`, started by the app | Administrator, for a few seconds, after the Windows prompt |
| `LRemoteService.exe run` | A copy in `%ProgramFiles%\LRemote Server`, started by Windows | None: the virtual account `NT SERVICE\LRemoteServer`. Starts the server, restarts it, closes it. No network |
| `LRemoteServer.exe` | The same folder: a copy of the app's program in Node mode, running `service.mjs` | The same account. Has the network |

This part needs no LocalSystem process at all. What the service can reach:

| Folder | Service | The person who turned it on | Other people |
|---|---|---|---|
| `%ProgramFiles%\LRemote Server` | Read | Read | Read |
| `%ProgramData%\LRemote\data`: accounts, keys, settings, `service.log` | Read, write | Nothing | Nothing |
| `%ProgramData%\LRemote\control`: status and requests | Read, write | Read, write | Nothing |

- **Data moves, it is never shared.** `on` copies the server's data and reads every file back. If the service does not come up, everything is removed and the app's own server continues with the original. Once it runs, the app keeps that original as `server.before-service` and never uses it again, because old data could bring back a revoked device. `off` copies the data to `handover`, and the app takes it from there.
- **Requests that need a person at the PC**, such as resetting a password, go through files in `control`, encrypted for the running server. Nothing was added to the network.
- **Firewall.** `on` opens port 8787 for this one program: everywhere on private and domain networks, for the same subnet on public ones. `off` closes it.
- **Sleep.** The PC does not sleep while the service runs.
- **Updates.** Updating the app does not touch the service, because that needs administrator rights. Settings then offer **Cập nhật dịch vụ** ("update service"). A version that does not start is rolled back.
- **Uninstalling the app** removes the service too and leaves the data in `handover`.
- **Not from a remote session.** The app refuses while the PC is being controlled, and Windows shows its prompt where remote input does not reach.

One weakness remains: the app itself is installed in the person's own folder, so a malicious program already running as that person could replace the installer part before they approve the Windows prompt. That is true of every per-user installer. It is why the lock screen part, which needs LocalSystem, should wait for a signed installer.

`setup.log` in the program folder records what `on` and `update` did. To build `LRemoteService.exe`, which holds both services: `apps/desktop/service/build.sh <folder>` with MinGW-w64.

Tests: `e2e/service.e2e.mjs` (the server in Node mode), `e2e/service-app.e2e.mjs` (the app moving its data, with a stand-in for the helper), and the `Windows service` workflow, which checks permissions, restarts, updates and removal on a real Windows. The `Windows installer` workflow does the same through the app's own buttons and Setup.exe.

## Administrator windows (built)

Windows drops input that a program sends to a window with more rights than its own. While such a window is in front, it drops input from that program for every window. So LRemote, which runs with ordinary rights, could not even move the pointer. Turned on in Settings under **Điều khiển cả cửa sổ quản trị** ("control administrator windows too"), with one Windows prompt.

| Piece | Rights | Does |
|---|---|---|
| `LRemoteInput.exe input-run`, the service `LRemoteInput` | LocalSystem, cut down to three privileges | Keeps the helper running in the desktop session of the person who turned it on. Nothing else |
| `LRemoteInput.exe input-press`, the helper | That person's ordinary token, without the administrator group, at integrity level "high" | Presses keys and buttons |

Both are copies of `LRemoteService.exe` in `%ProgramFiles%\LRemote Input`; the source is `service/input.c`. Neither has a connection to the network, reads files other than its own list, or can start programs on request. The app keeps doing everything else with ordinary rights.

**Who may press.** The helper listens on a named pipe that only this person's programs can open, on this machine only. That is not enough: any program of the same person could open it, or take over the app, and would then control administrator windows, which Windows itself does not allow it. So the helper does not believe the app.

1. For each connection the helper makes a new key and sends it out.
2. The controlling device, say the Mac, answers with a key of its own and signs both keys, and the PC's key, with its device key. That private key never leaves the Mac.
3. The helper checks that the device is in `devices.txt`, checks the signature, and derives an AES-256-GCM key that only the two of them have.
4. The Mac encrypts every event with it. Each carries a number that must rise, so nothing can be made up, changed or played back.

The app on the PC only carries the messages and cannot read them. `packages/protocol/src/guard.ts` is the Mac's half.

- **The list is fixed.** `devices.txt` holds the keys of the devices that were approved when an administrator turned this on. A device approved later has to be added in Settings, with the Windows prompt again. The PC's own key does not count, because a program running on the PC could use it.
- **Other programs of this person** cannot stop the helper, write to its memory, read it or replace its file.
- **The red sign, the stop button and revocation** work as before: when the session ends, the app closes the pipe and the helper releases every key.
- **Removing.** Settings, or uninstalling the app, removes the service, its folder and the list.
- **Older devices** and devices that are not on the list keep the ordinary way.

What gets worse, and what stays:

- A stolen device that is approved, unlocked and on the list can now do anything an administrator can on that PC, not only what the person can. Revoke it, then press **Cập nhật** ("update") on the PC.
- A program of the same person can keep the helper's four connections busy. Input then goes the ordinary way, as if this were off.
- The picture still comes from the app. A malicious program that takes over the app could show the controlling person a false picture and lead them to click on something else.
- The weakness of the per-user installer named above applies here too, and weighs more: a malicious program that already runs as this person could replace `LRemoteService.exe` before they approve the Windows prompt. A signed installer closes it.

Tests: `packages/protocol` checks who is accepted. `e2e/desktop.e2e.mjs` covers switching to the helper and back with a stand-in. The `Windows input` workflow installs the real service, controls a window with higher rights, and tries to get past the helper from an ordinary program.

# Lock screen and sign-in: design

## Goal

LRemote controls a PC only after someone signs in to Windows, and it cannot show the lock screen or administrator prompts. After a power cut, a person has to go to the PC, or Windows has to sign in by itself. This part would remove that choice.

| Situation | Today | With the service |
|---|---|---|
| After a restart, before sign-in | Server runs with the service above; the PC cannot be controlled | The sign-in screen can be seen and used |
| Lock screen | Picture stops, input is ignored | Seen and used |
| Windows of programs that run as administrator | Used, with the helper above | The same |
| Administrator prompts (UAC) | Picture freezes | Seen; answering them is a separate switch, off by default |

## What Windows allows

- Sign-in, lock screen and UAC prompts live on a separate "secure" desktop. Only a process running as LocalSystem may capture it ([DuplicateOutput](https://learn.microsoft.com/en-us/windows/win32/api/dxgi1_2/nf-dxgi1_2-idxgioutput1-duplicateoutput)).
- Services run apart from the screen, in session 0. So the service has to start a helper inside the console session. Microsoft staff describe this pattern in their forum, but no documentation covers it for the time before sign-in ([thread](https://learn.microsoft.com/en-us/answers/questions/6079966/supported-windows-11-integration-for-remote-assist)).
- **Main risk.** Since the updates of 2026-01-13, Windows authentication dialogs accept typing only from a physical keyboard, trusted accessibility apps, and apps running as administrator. Microsoft calls the administrator route temporary and asks apps to stop typing into these dialogs ([KB5080542](https://support.microsoft.com/en-us/servicing/os/windows/docs/2026/01/new-behavior-restricting-certain-applications-to-autofill-credentials-introduced-by-the-windows-janu)). A LocalSystem helper should pass, but nobody at Microsoft confirms it for the sign-in screen, and a later update could close it.
- The documented way to sign in is a credential provider: a small component that hands Windows the password through its own interface. It is the fallback if typing stops working. Entra ID accounts have limits there.
- Ctrl+Alt+Del can be sent by a service only if a policy on that PC allows it ([SendSAS](https://learn.microsoft.com/en-us/windows/win32/api/sas/nf-sas-sendsas)). Most home PCs do not ask for Ctrl+Alt+Del.

## Shape

The desktop app keeps doing what it does while someone is signed in, at full speed. The service adds a second, separate host for the screens the app cannot reach. The viewer moves between the two by itself.

```
LRemote app (signed-in user)       normal desktop, as today
LRemote Service (LocalSystem)      no network; starts and watches the two below
  ├ Engine (own low-rights account)  server, WebRTC, trust chain; has the network
  └ Helper (LocalSystem, on screen)  captures and types on the secure desktop; no network
```

- **Engine** runs under a virtual service account that can read its own data folder and little else. It holds the server's data, so the server no longer depends on anyone signing in.
- **Helper** is a small native program. It accepts only a short, fixed list of commands over a pipe that only the engine may open: start, stop, mouse, key, frame size. It has no command to run programs or read files.
- **Identity.** The engine has its own device key. The app approves it when the service is installed, so it sits in the same signed chain and one revocation covers both. The device list shows one PC.
- **Moving between hosts.** The app already reports `locked`. The viewer then opens a session with the engine, and returns to the app after unlocking.

## Security

What gets worse: a stolen, approved device can today use an unlocked desktop. With the service it can also reach the sign-in screen, where it still needs the Windows password. With UAC control on, it can become administrator.

Rules for the build:

1. The network-facing part never runs as LocalSystem. Our Chromium-based engine is large and parses data from outside.
2. Everything installs into `Program Files`, where ordinary programs cannot replace it. A LocalSystem service started from a user's folder would hand administrator rights to any program that user runs.
3. The pipe checks who is calling, and the helper treats every message as hostile.
4. The red sign is drawn on the secure desktop too. If it cannot be drawn, there is no session. There is no hidden mode.
5. Off by default. Turning it on needs an administrator at the PC, and never works from a remote session.
6. UAC control is a second switch, off by default.
7. The Windows password travels inside the encrypted session, and is never stored or logged.
8. A stop button and revocation work the same as in the app. Every use is written to the history.
9. Uninstalling removes the service, its account and its key, and asks before deleting the server's data.

## Order of work

1. **Probe.** A small test program for the real PC that answers three questions: can the helper see the lock screen, click on it, and type into the password box on that Windows version. Everything else depends on the answer.
2. **Server in the service.** Done, see above.
3. **Lock screen and sign-in.**
4. **UAC prompts**, if wanted.
5. **Credential provider**, only if typing is blocked.

What can be tested on Linux with Wine: installing, starting and stopping the service, the pipe and its checks, and the server's move. Wine has no secure desktop, so steps 1, 3 and 4 need the real PC.

## Decisions for the product owner

1. May LRemote install a service with the highest rights on the PC? The installer would ask for administrator approval once. **Yes, 2026-12-24.**
2. Should a remote session be able to answer administrator prompts?
3. Buy a code-signing certificate before this ships? Without one, Windows and antivirus software are more likely to warn about or block a program like this. Prices are in [DESIGN.md](DESIGN.md), section 8.
