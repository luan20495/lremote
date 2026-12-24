# Windows service

Status, 2026-12-24: the product owner agreed to a service, and the server part is built (0.1.9). The lock screen part is a design and waits for the [probe](../tools/lock-probe/README.md) to run on a real PC.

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

`setup.log` in the program folder records what `on` and `update` did. To build the helper: `apps/desktop/service/build.sh <folder>` with MinGW-w64.

Tests: `e2e/service.e2e.mjs` (the server in Node mode), `e2e/service-app.e2e.mjs` (the app moving its data, with a stand-in for the helper), and the `Windows service` workflow, which checks permissions, restarts, updates and removal on a real Windows. The `Windows installer` workflow does the same through the app's own buttons and Setup.exe.

# Lock screen and sign-in: design

## Goal

LRemote controls a PC only after someone signs in to Windows, and it cannot show the lock screen or administrator prompts. After a power cut, a person has to go to the PC, or Windows has to sign in by itself. This part would remove that choice.

| Situation | Today | With the service |
|---|---|---|
| After a restart, before sign-in | Server runs with the service above; the PC cannot be controlled | The sign-in screen can be seen and used |
| Lock screen | Picture stops, input is ignored | Seen and used |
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
