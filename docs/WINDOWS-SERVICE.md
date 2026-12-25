# Windows service

Status, 2026-12-25: two separate services are built, each with its own switch. Neither runs before someone at the PC agrees; the app asks for the second one by itself (0.1.17). One runs the server at boot (0.1.9). The other presses keys on administrator windows (0.1.11), on Windows' administrator prompts and on the lock screen (0.1.12). Controlling a PC before anyone has signed in, right after a restart, is still a design.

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
- **Updates.** Updating the app does not touch the service, because that needs administrator rights. The app then asks once, together with the helper below (0.1.17), and Settings offer **Cập nhật dịch vụ** ("update service"). A version that does not start is rolled back.
- **Uninstalling the app** removes the service too and leaves the data in `handover`.
- **Not from a remote session.** The app refuses while the PC is being controlled, and Windows shows its prompt where remote input does not reach.

One weakness remains: the app itself is installed in the person's own folder, so a malicious program already running as that person could replace the installer part before they approve the Windows prompt. That is true of every per-user installer. It is why the lock screen part, which needs LocalSystem, should wait for a signed installer.

`setup.log` in the program folder records what `on` and `update` did. To build `LRemoteService.exe`, which holds both services: `apps/desktop/service/build.sh <folder>` with MinGW-w64.

Tests: `e2e/service.e2e.mjs` (the server in Node mode), `e2e/service-app.e2e.mjs` (the app moving its data, with a stand-in for the helper), and the `Windows service` workflow, which checks permissions, restarts, updates and removal on a real Windows. The `Windows installer` workflow does the same through the app's own buttons and Setup.exe.

## Administrator windows, administrator prompts and the lock screen (built)

LRemote runs with ordinary rights, and Windows keeps three things from such a program:

- **Administrator windows.** Windows drops input that a program sends to a window with more rights than its own. While such a window is in front, it drops input from that program for every window, so not even the pointer moved.
- **Administrator prompts and the lock screen.** They live on a desktop of their own, the "secure desktop". Only a LocalSystem process may see it or press anything there.

One switch, **Điều khiển đầy đủ** ("full control"), lifts both, with one Windows prompt.

**Asked once, by the app itself (0.1.17).** As soon as the PC allows control and trusts another device, the app says what full control allows, that it can be switched off, and that Windows will ask. The person presses **Tiếp tục** ("continue") and then Windows' own **Yes**. Nothing answers that prompt for them. "Later" is remembered. It asks again only where Windows leaves no other way:

| When | Why |
|---|---|
| A new app version brings a new helper or a new server service | Files in `Program Files` can only be replaced by an administrator. `LRemoteService.exe rights <app folder or -> <PC's key> <device keys>` replaces both under one prompt |
| The very first other device is approved, or one is approved on the PC itself | The list has to be written by an administrator. Pressing approve at the PC goes straight on to Windows' prompt |

A device approved **by a device that is on the list** needs nothing at the PC; see "The list" below.

The app starts this from a remote session only while the helper is already on, because then the controlling person can see and answer the prompt. Turning it on for the first time takes someone at the PC.

| Program, all the same file | Rights | Does |
|---|---|---|
| `LRemoteInput.exe input-run`, the service `LRemoteInput` | LocalSystem, cut down to three privileges | Keeps the other two running in the desktop session of the person who turned it on. Nothing else |
| `input-check`, the gatekeeper (`service/check.c`) | LocalService, a small account of Windows itself, without privileges, at integrity level "high" | The only one that listens to other programs. Decides whose events count |
| `input-press`, the hands (`service/press.c`) | LocalSystem without its privileges | Presses keys and buttons. On the secure desktop it also shows the red sign and takes the pictures |

The file is a copy of `LRemoteService.exe` in `%ProgramFiles%\LRemote Input`; `service/input.c` is the service. None of the three has a connection to the network, reads files other than the list, or can start programs on request. The hands take five short messages, from the gatekeeper only, over a pipe that the service made for the two of them.

**Who may press.** The gatekeeper listens on a named pipe that only this person's programs can open, on this machine only. That is not enough: any program of the same person could open it, or take over the app, and would then control administrator windows, which Windows itself does not allow it. So the gatekeeper does not believe the app.

1. For each connection the gatekeeper makes a new key and sends it out.
2. The controlling device, say the Mac, answers with a key of its own and signs both keys, and the PC's key, with its device key. That private key never leaves the Mac.
3. The gatekeeper checks that the device is in `devices.txt`, checks the signature, and derives an AES-256-GCM key that only the two of them have.
4. The Mac encrypts every event with it. Each carries a number that must rise, so nothing can be made up, changed or played back.

The app on the PC only carries the messages and has no key to read them. `packages/protocol/src/guard.ts` is the Mac's half.

**Who the gatekeeper is.** Another program could open a pipe with that name first and collect what the controlling person types. So the service makes a key pair for every start. The public half goes into `session-<number>.txt` in the protected folder, the private half to the gatekeeper only. The gatekeeper signs its key of step 1 with it, and the app passes nothing on before it has checked that. On a PC without this service the app does not open the pipe at all.

**Where a click lands.** The app says which display is being viewed. The hands take the nearest whole display and nothing else, so a program that takes over the app cannot bend every click towards one button.

**The secure desktop.** The hands notice when Windows switches to it. They show the red sign there, with the names of all controlling devices; pressing the sign makes them stop at once, whatever the app does, and ends the session. Without the sign on that very desktop they send no picture and press nothing. The gatekeeper passes the pictures on only to a connection whose device has signed in, and the app shows them to the viewer in place of its own capture. A password typed there travels encrypted from the controlling device to the gatekeeper.

- **The list.** `devices.txt` holds the keys of the devices that were trusted when an administrator agreed. Only an administrator can change it.
- **Devices approved later (0.1.17).** Every approval is signed with the approving device's key. The app hands the gatekeeper this approval, and the gatekeeper checks the signature itself (`vouch()` in `check.c`, `vouchFor()` in `guard.ts`). It has to come from a device on the list. Since 0.1.18 only one approval counts, not a chain of them: a device let in by a device that was itself let in later needs the Windows prompt. The app no longer hands over approvals by a revoked device. The PC's own key never counts, neither on the list nor in a chain, because a program running on the PC could use it. So a program on the PC cannot let anyone in, and a device approved on the PC still needs the Windows prompt.
- **Other programs of this person** cannot stop these programs, write to their memory, read it or replace the file.
- **The red sign, the stop button and revocation** work as before: when the session ends, the app closes the pipe and the hands release every key.
- **Removing.** Settings, or uninstalling the app, removes the service, its folder and the list.
- **Older devices** and devices that are not on the list keep the ordinary way.

What gets worse, and what stays:

- A stolen device that is approved, unlocked and on the list can now do anything an administrator can on that PC, not only what the person can. At the lock screen it still needs the Windows password. Revoke it, then press **Cập nhật** ("update") on the PC.
- A device on the list can bring in others by approving them. The gatekeeper has no connection to the server, so it does not learn about revocations: the app refuses a revoked device, but a malicious program that has taken over the app could still use an old approval together with that device's key. **Cập nhật** removes the revoked device itself from the list; what it approved falls with it.
- Pictures of the lock screen and of prompts pass through the app, so a program that takes over the app during a session can see them. Windows shows passwords there as dots.
- A program of the same person can keep the gatekeeper's ten connections busy. Input then goes the ordinary way, as if this were off.
- The controlling device believes the app about the picture and about which key is the gatekeeper's. A malicious program that already runs as this person and takes over the app could show a false picture, hold events back, or pretend to be the gatekeeper and collect what is typed, a Windows password included. It cannot make up events, but it could lead the controlling person to click on something else. Closing this needs the gatekeeper's key stored on the controlling device; not built.
- The weakness of the per-user installer named above applies here too, and weighs more: a malicious program that already runs as this person could replace `LRemoteService.exe` before they approve the Windows prompt. A signed installer closes it.

Tests: `packages/protocol` checks who is accepted, and who is vouched for. `e2e/desktop.e2e.mjs` covers switching to the helper and back with a stand-in. The `Windows input` workflow installs the real service, controls a window with higher rights, tries to get past the gatekeeper from an ordinary program, unlocks the lock screen by typing the password, starts a session while the PC is locked, and answers an administrator prompt.

# Before anyone signs in: design

## Goal

The lock screen works while the person's session exists, because LRemote keeps running in it. After a restart nobody is signed in, LRemote is not running, and a person has to go to the PC, or Windows has to sign in by itself. This part would remove that choice.

| Situation | Today | With this part |
|---|---|---|
| After a restart, before sign-in | The server runs with the service above; the PC cannot be controlled | The sign-in screen can be seen and used |
| Lock screen, administrator prompts and windows | Work, once turned on | The same |

## What Windows allows

Measured on 2026-12-24 on Windows Server 2025, build 26100.34034, the same generation as Windows 11 24H2, with the [probe](../tools/lock-probe/README.md): a LocalSystem program in the console session can take pictures of the lock screen both ways (GDI, and the fast [DuplicateOutput](https://learn.microsoft.com/en-us/windows/win32/api/dxgi1_2/nf-dxgi1_2-idxgioutput1-duplicateoutput)), draw on it, move the pointer, and type into the password box.

- **What could close it.** Since the updates of 2026-01-13, Windows authentication dialogs accept typing only from a physical keyboard, trusted accessibility apps, and apps running as administrator. Microsoft calls the administrator route temporary and asks apps to stop typing into these dialogs ([KB5080542](https://support.microsoft.com/en-us/servicing/os/windows/docs/2026/01/new-behavior-restricting-certain-applications-to-autofill-credentials-introduced-by-the-windows-janu)). A LocalSystem program passes today; a later update could change that.
- The documented way to sign in is a credential provider: a small component that hands Windows the password through its own interface. It is the fallback if typing stops working. Entra ID accounts have limits there.
- Ctrl+Alt+Del can be sent by a service only if a policy on that PC allows it ([SendSAS](https://learn.microsoft.com/en-us/windows/win32/api/sas/nf-sas-sendsas)). Most home PCs do not ask for it; servers and PCs in a company domain often do, and there the lock screen cannot be opened from afar.

## Shape

The desktop app keeps doing what it does while someone is signed in. The service adds a second, separate host for the time before that. The viewer moves between the two by itself.

- **Engine**: WebRTC and the trust chain under a virtual service account that can read its own data folder and little else. Our engine is large and parses data from outside, so it never runs as LocalSystem.
- **Gatekeeper and hands** as above, started in the console session before anyone signs in.
- **Identity.** The engine has its own device key. The app approves it when this is turned on, so it sits in the same signed chain and one revocation covers both. The device list shows one PC.

The rules above stay: off by default, turned on at the PC only, everything in `Program Files`, the sign always visible, the Windows password never stored or logged.

## Decisions for the product owner

1. May LRemote install a service with the highest rights on the PC? **Yes, 2026-12-24.**
2. Should a remote session be able to answer administrator prompts? **Yes, 2026-12-24**: remote control without limits, as other products do.
3. Buy a code-signing certificate? Without one, Windows and antivirus software are more likely to warn about or block a program like this, and the weakness of the per-user installer stays open. Prices are in [DESIGN.md](DESIGN.md), section 8.
