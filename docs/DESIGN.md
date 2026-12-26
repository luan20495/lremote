# LRemote design

The product is for internal use first, with the way kept open to sell it later.

## 1. Chosen approach

Our own TypeScript core on WebRTC, with Electron for the desktop app.

| Option | Gains | Costs |
|---|---|---|
| Build on RustDesk | Complete at once and proven on every system | AGPL-3.0: distributing it, or offering it over a network, means publishing the modified source. That rules out a closed-source product. Accounts and the address book belong to the paid server, from 11.88 USD a month for one user |
| Flutter with WebRTC | One interface for every device | Screen capture and input injection still need native code for Mac and Windows, and the web build is heavier |
| **Electron with WebRTC (chosen)** | Chromium's screen capture, hardware encoding and encryption are ready to use; web and phone share the core; permissive licences allow a closed-source product | The app is about 130 MB, and latency is harder to push down than with custom native code |

If measurements on real machines are not smooth enough, only capture and encoding would be rewritten in Rust. Accounts, protocol and interface stay.

## 2. Parts

```
Mac/Windows app ─┐                              ┌─ Mac/Windows app
browser ─────────┼─ HTTPS + WebSocket ─ server ─┤  (controlled machine)
phone, tablet ───┘   (accounts, handshake)      └──────┐
        └──────── WebRTC: picture, mouse, keys ────────┘
              direct, or through TURN when a direct route fails
```

- **Server** (`apps/server`): NestJS with PostgreSQL or embedded PGlite. It keeps accounts and device lists and passes handshake messages. It never sees the picture or the keys. The desktop app can also run it, so a local network needs nothing else.
- **Core** (`packages/core`): sign-in, chain of trust and control sessions.
- **Desktop app** (`apps/desktop`): a hidden window captures the screen, and a helper process injects input through `SendInput` (Windows) and `CGEvent` (Mac). The helper is separate because Windows holds a window's thread from the press on its close button until the release. When the main process injected the input, a remote click on the close button of LRemote's own window hung the whole app (confirmed on Windows Server 2025 with 0.1.5).

## 3. Security

- **A password alone is not enough.** A new device stays pending until an existing device compares its code and signs the approval.
- **The password never leaves the device either** (0.1.19). The app proves that it knows it, by OPAQUE (RFC 9807), and what goes with the proof is encrypted: codes of the second step, new recovery codes, the secret for the authenticator app, a new password. So Cloudflare, which ends TLS in front of the server, sees neither, and has nothing to try guesses on. The server keeps a record that whoever steals it can still try guesses on, as with any password hash. The OPAQUE code is a library, not ours: it wraps `opaque-ke`, and reviews from outside covered earlier versions only: `opaque-ke` 0.5.0 in 2021, and the wrapper before 0.8.1 in 2023. Every success after a proof comes back encrypted, and the app takes no other, so nobody on the way can show made-up recovery codes or claim that a device was removed. The passwords of accounts from before 0.1.19 were moved over from their old hash; an old copy of the database is therefore as good as such a password, so the apps advise a new one. Without `server.key` the records are of no use: known devices go on, and a new password has to be set on the server machine. Apps from before 0.1.19 still send the password until they are updated.
- **Private keys never leave the device.** Apps store no password and no long-lived token; they sign with the device key whenever they need a token.
- **Picture, input, clipboard and files are encrypted between the two devices, both ways**, on every route. The relay and the server carry them without being able to read them. All handshake messages are signed with the device keys, so nobody in the middle can put a key of their own in. They are not encrypted: the server and Cloudflare see device names and network addresses.
- **A compromised server cannot control a machine by itself, as long as only apps are approved.** The controlled machine checks the signature chain against its own pinned keys. **An approved browser is the exception.** It loads its program from the server at every visit, so whoever controls the server or the Cloudflare account could give it a changed page that uses the browser's key. No measure inside a web page closes this. Protect the Cloudflare account with a second factor, and do not keep browsers approved that nobody uses.
- **There is no hidden mode.** The red banner appears before any frame leaves the machine. If the banner goes away for any reason, the session stops and every key is released.
- **Revocation is immediate**, even mid-session, and machines remember revoked devices. From then on nothing that a revoked device has signed counts. Revoking takes out what the device let in as well, unless the person names those devices and keeps them; machines then pin the ones that stay, if they had seen them approved before (0.1.18). A machine that was off when a device joined asks for its code to be compared. What removed devices had let in before this version stays, and the apps ask the owner once whether it is theirs.
- **Changing who is in the account takes the password again** (0.1.18): approving, revoking another device, letting one in after `pairing_closed`, new recovery codes. An unlocked phone in the wrong hands, or a script in a page, cannot do it with the device key alone.
- **A second step for new devices** can be turned on (0.1.18): a code from an authenticator app (RFC 6238), or a recovery code, after the right password. It is also asked for a password change and new recovery codes. Each code counts once. The secret is stored encrypted with a key that is not in the database. Approved devices connect without it.
- **A browser signs in again every day** (0.1.18): password, and the code where the second step is on, and again at once after a password change. The device stays approved, and a running session is not cut off. Apps are not asked.
- **The owner hears about it** (0.1.18). Every approved device that is on shows a notice when a device asks to join, is approved, revoked or recovered, when the password or the second step changes, at the third wrong password within six hours, when strangers are being turned away, and when someone goes on with the right password but not the code (see the weak points for who does not). The history keeps the address and, through Cloudflare, the country, and joins repeated failures of one day and address into one line so that they push nothing out.
- **Approved devices connect without asking.** This is the product owner's choice, so comparing codes at approval is the main gate. Each machine can switch to asking every time or to refusing control. Switching to direct mode is blocked while the machine is being controlled. Devices that joined by recovery code are refused until they are confirmed on that machine.
- **Whoever starts a session shows that it is them** (0.1.20). The controlling device asks for a face, a fingerprint or a PIN, and nobody has to press anything at the controlled machine, which waits for the answer before it opens anything. In a browser the answer is a passkey (WebAuthn) that the controlled machine checks by itself. Installed apps ask Touch ID, the Mac's own password or Windows Hello; the controlled machine has only the app's signed word for that, so it helps against an unlocked device in the wrong hands, not against someone who has taken the device key out of it. The account's password works everywhere, so nobody is locked out by a broken scanner. An app from before 0.1.20 cannot answer, and updating one machine must not lock out the others. So an installed app is let in without the question until its device has once come with one that knows it, and never again after that, whatever app it comes with. A page in a browser only has to be loaded again, so it gets no such exception. The settings name the devices that are still let in this way. A session that broke off may come back within ten minutes without a question, but not one that somebody ended, even if the link was down at that moment: the device that ended it says so when it comes back. Each machine can switch it off, though not while it is being controlled.
- **Cloudflare's code by email can stand in front of the web page** (0.1.20), once a day. The server checks Cloudflare's signature itself and hands out a pass of its own, because the calls that the apps need have to stay open in Cloudflare. From the internet, a browser does nothing without a pass, and a device that the account does not know cannot even try a password. Known apps go on with their keys, so a machine far away stays within reach when mail or Cloudflare's door fails. Setting it up is the owner's, step by step in the [guide](vi/INTERNET.md). A mistake in the settings keeps browsers out and lets the apps go on. A line that the server cannot read at all would leave its part switched off behind a door that looks shut, so the app shows whether it is on and names such lines.
- **Passwords need 6 characters**, and easy guesses are refused. A correct guess still only creates a pending device. Sign-in stops after 10 tries per account and 30 per address in 15 minutes, and recovery codes after 10 tries an hour. The counters are stored, so restarting the server does not clear them (0.1.18). Raise `PASSWORD_MIN` before selling.
- **Strangers on the internet can try passwords, but not many.** The product owner chose this over a ten-minute window that someone had to open first. The app-embedded server treats anything from its tunnel listener (`127.0.0.1:8788`), with forwarding headers, or from a public address as outside. From outside, a device whose key it does not know gets 10 tries per address and account in 15 minutes, and one account takes 100 tries a day from all such devices together. After that it refuses with `pairing_closed`, and an approved device can let one new device in for ten minutes. The local network and devices with a known key are counted apart, so guessing locks out nobody the owner knows. Unknown emails get the same answers at the same pace.
- **The local network has a daily limit too** (0.1.18): 100 wrong passwords a day from devices it does not know, with the same way out.
- **A flood of sign-ins does not stop the server** (0.1.18). Passwords are hashed in a thread of their own. Unknown devices from the internet wait behind everyone else, at most four at a time, and take 60 tries a minute all together, whatever their addresses. One IPv6 /48 counts as one customer on top of the /64.
- **The approval list cannot be flooded.** Getting on it takes the right password. At most 5 devices a day come from outside, 10 can wait at once, they leave after a day, and changing the password throws them out.
- **An approval is the last gate.** Whoever is approved controls every machine in direct mode, so the codes must be compared every time.
- **Nobody outside can claim a fresh server.** Without an invite code, the first account can be created only from the local network.
- **Limits per address** count one IPv6 /64 as one address. At most 200 WebSocket connections may be waiting to sign in, 150 of them from outside, 6 from one address and 12 from one IPv6 /48, each with 10 short messages at most, and each is dropped after 10 seconds (0.1.18). So one address cannot keep a PC from coming back.
- **A malformed address in an upgrade request stopped the server** in versions up to 0.1.9, without a sign-in and also through the tunnel. It gave no access; the app or the service started the server again. Fixed in 0.1.10.
- **Administrator windows, prompts and the lock screen are a separate switch**, off by default. The part with higher rights accepts input only from the devices listed when it was turned on, and only as encrypted events that they signed in for. It believes neither the server nor the app on that PC. [WINDOWS-SERVICE.md](WINDOWS-SERVICE.md) has the details and what gets worse with it.
- **A controlled machine cannot push files.** The controlling app takes only what its person asked for: one answer to each question, 200 files at most, one after the other, and nothing more once a minute has passed since the last one ended (0.1.18, 0.1.19). Files that arrive carry the system's own mark for downloads, and kinds that act when a folder is merely opened, such as shortcuts, are refused.
- **Relay credentials belong to one device** and are cancelled at Cloudflare when it is revoked (0.1.18). The server asks again every minute until Cloudflare confirms it, also after a restart (0.1.19).
- **The Mac app does not run foreign code** (0.1.18): the switches that start Electron as plain Node, take options from the environment or open a debugger are off, so another program cannot borrow LRemote's rights that way. An unsigned app cannot close every such way; that needs a signed build with the hardened runtime.
- **An update has to be signed** (0.1.21), by a key that is neither in this repository nor at GitHub, and nothing is fetched or installed without a press. A Mac app never runs code from a folder that other programs can write to. [UPDATES.md](UPDATES.md) has the details.
- **Three switches need someone at the machine** (0.1.21): asking the router for a port, running the Cloudflare tunnel, and choosing its file. A session from afar can switch them off, not on. The router's answers count as a stranger's: only from the router itself, cut to 64 KB and four seconds. A tunnel file that opens anything but web pages, or writes files, is not started, because others with an account on the PC may be able to change it.
- **What a stranger sees through the tunnel:** the sign-in page and the protocol version. Nothing else.
- **Forgotten password:** it can be reset only on the machine that runs the server, with a confirmation, and not while that machine is being controlled.

**Compared with other products.** On 2026-12-21 TeamViewer closed a chain of flaws that let strangers run code on a machine without signing in (CVE-2026-125690, bulletin TV-2026-1017); it withholds the details. What the same kind of flaw could reach here: the server parses requests before sign-in, and runs with the rights of the person signed in, or of a virtual account with access to its own folder only when it is a Windows service. It never runs as LocalSystem. The only part that does is the small service for administrator windows and the lock screen, which has no connection to the network.

Known weak points: whoever tries a password learns from the first half of the proof whether it is right, and can stop there; that counts as a try like any other, but the notice about a right password with a missing code then does not come. Someone who copies the key out of an approved device can control every machine in direct mode until it is revoked, though it cannot let others in or lock the owner out without the password. Cloudflare ends TLS at its edge. It sees emails, device names, addresses, when who connects, and the 15-minute tokens, which open lists and settings that need no password but no session. A recovery code typed to approve a waiting device, and the six digits that turn the second step on, are not encrypted beyond TLS. Whoever controls the Cloudflare account could change the web page a browser loads, and that page could then read the password typed into it. If the server is compromised at the very moment a new device is added, that device could pin the wrong root. The second step is off until the owner turns it on, and passkeys only answer who is there; they do not sign anyone in. No outside party has audited the app.

## 4. Two routes

- **Same network:** the picture goes straight between the machines and never touches the internet. With the server on the same network, sign-in and discovery work without internet too.
- **Over the internet:** direct if both networks allow it, otherwise through TURN. Two machines with public IPv6 find each other directly even when their IPv4 routers keep them apart (tested on simulated networks on GitHub's Linux); a firewall for IPv6 in the router can still prevent it.
- **Network change mid-session:** the app finds a new route and keeps the session for up to 45 seconds.
- **Tunnel:** `cloudflared` on the server machine forwards a public name to the tunnel listener. Only pages, sign-in and handshakes pass through it. The [internet guide](vi/INTERNET.md) (Vietnamese) has the steps.
- **The server gone mid-session:** the picture and the keys go on, because they do not pass through it. When it is back, or has restarted, both sides take the session up again. A device that was revoked meanwhile is cut off as soon as either the controlled machine or the server hears of it.
- **The session itself breaks:** the desktop viewer connects again by itself for about ten minutes.
- If the server is on the internet and both machines are offline, no new session can start. Set a fallback address in Settings when the server also has a local one.

### Several devices at once

Up to eight devices of the account can control one machine at the same time (`MAX_SESSIONS`). Nobody is pushed out.

- **One pointer, one keyboard.** The pointer goes where the last device put it. While one device holds a mouse button, the others cannot move, click or scroll; after 3 seconds without an event from it they can. Shift, Control, Alt and Command count only for the device that holds them: they are lifted while another one types and come back for their owner. A device that leaves lets go of its own keys and no others. The rules are in `Crew` in `src/main/input/types.ts`, and again in `service/press.c` for administrator windows. A device that goes the ordinary way next to one that uses the helper is the exception: these two do not know of each other's keys.
- **The sign** lists everyone, on each display that somebody looks at. Its button ends all sessions.
- **Clipboard:** the machine has one, so what one device puts there goes to the others too.
- **Picture:** the screen is captured once for all that show it at the same rate (`shared-capture.ts`). It is encoded for each device, because each has a network, a quality and a display of its own. A capture that others use already gives nothing until the screen changes, so a newcomer borrows the newest picture (`steady.ts`).
- **Relay:** its limits hold for the machine, not for each device. The devices that use the relay now share them equally; one that nobody has touched for a while leaves seven eighths of its part to the others, and one with a hidden window all of it.

| Controlled machine, 1280×720 at 60 fps, software encoding (`npm run bench:viewers`) | Nobody | 1 device | 2 | 3 |
|---|---|---|---|---|
| Scrolling text, processor, share of one core | 35% | 66% | 78% | 91% |
| Film, processor | 32% | 75% | 109% | 142% |
| Film, sent directly | 0 | 11.8 Mb/s | 26.2 | 40.7 |
| Film, sent through a relay | 0 | 8.0 Mb/s | 7.8 | 7.6 |

A hardware encoder takes most of this off the processor, but graphics cards limit how many pictures they encode at once; above that, WebRTC encodes in software. Not measured on a real PC.

### Keeping Cloudflare TURN free

Cloudflare charges 0.05 USD per GB above 1,000 GB a month and offers no cap (read at developers.cloudflare.com on 2026-12-24). So LRemote has its own.

- The controlled machine counts every byte on relayed routes, both ways, plus 60 bytes a packet for headers. Against the network card, with coturn, the count was 2.9% too high, never too low. Cloudflare bills only one direction, so the real bill is lower still.
- The server adds it up per day in its database, so restarts change nothing. At `RELAY_LIMIT_GB`, 900 by default, over the last 31 days, it stops handing out TURN and ends relayed sessions with a clear message. Direct routes and STUN go on.
- 31 rolling days cover any billing month, whatever day it starts on.
- Without the server, the controlled machine still stops at what was left when they last spoke.
- Hosts older than 0.1.10 cannot count, so they get no Cloudflare TURN.
- Through TURN everything together gets at most 8 Mb/s, 12 in sharp mode, and 2 Mb/s while the screen rests if the encoder pads. Until 0.1.14 spare packets came on top, up to 5 Mb/s on a network that loses packets.
- Tried and dropped: a lower limit while the picture is finer than anyone can see. Scrolling text then froze for 150 to 190 ms now and then, against 30, and took about as much as before.
- When little is left of the 900 GB, the picture gets coarser instead of the session ending: 5 Mb/s below 300 GB, 3.5 below 150, 2.5 below 50.
- A host may see the other machine's relay as an unknown address, if the message about it got lost. Until 0.1.14 such a session was neither counted nor limited. Now the viewer says how it is connected, and until it does, an unknown address counts as a relay.

| One hour through TURN, measured with software encoding at 1920×1080 | GB |
|---|---|
| Nearly still page | 0.05 |
| Text that scrolls without a pause | 1.8 to 2.1 |
| Film in a window | up to 3.6 |
| At rest: nobody has touched it for 5 or 10 minutes | 0.04 still, 0.2 to 0.7 with movement |
| Window hidden | 0.005 |

At 10 hours a day for 31 days, the 900 GB allow 2.9 GB an hour on average, 6.4 Mb/s without a pause.

- **Files (0.1.17)** count like everything else and share the 8 Mb/s: a quarter of a session's share while the picture moves, more when it leaves some. A file larger than what is left of the 900 GB is refused before it starts. Files add no cost: they stop at the same limit.

What it cannot see: other uses of the same Cloudflare account, up to 10 seconds of traffic when a machine crashes, and traffic counted while the server was away if the machine then crashes. The 100 GB margin is for these.

### Measurements

Measured on a 4-core Linux virtual machine with simulated networks, software encoding and scrolling text at 1280×720. **These are not Mac or Windows numbers.** Repeat them with `npm run bench:net`.

| Simulated network | fps | Click to visible change (median / 90th percentile) |
|---|---|---|
| Same router | 57 | 38 / 41 ms |
| Good internet, 30 ms ping | 53 | 74 / 82 ms |
| Poor internet, 100 ms ping, 2% loss, 4 Mb/s | 41 | 168 / 189 ms |
| Through TURN, 8 ms per hop | 54 | 76 / 83 ms |

Cutting the direct route mid-session froze the picture for 4.3 seconds before it continued through TURN. A new network address took 2.3 seconds. Losing the server for 3 seconds had no effect. Removing the receiver's display buffer brought the same-router case from 52 to 38 ms and from 47 to 57 fps.

**0.1.10 compared with 0.1.9**, two real apps on the same virtual machine, 1920×1080, software encoding (`npm run bench:desktop`, 3 runs):

| | 0.1.9 | 0.1.10 |
|---|---|---|
| fps shown | 56 to 58 | 56 to 58 |
| Click to picture, median | 65 to 69 ms | 65 to 73 ms |
| Pointer: hand to remote machine, median (90th percentile) | 12 to 14 ms (18 to 20) | 1.4 to 2.7 ms (3.5 to 6) |
| Pointer updates a second | 61 | 240 to 256 |
| Processor, controlled side | 60 to 64% of a core | the same |

Of the 65 ms, about 23 are the virtual machine's screen capture, 12 the test page itself and 9.5 encoding and network.

**First real machines**, a Mac controlling a Windows 11 PC through Cloudflare TURN with 0.1.9 on 2026-12-24: hardware H.264 on the PC, network 57 to 81 ms, but 1 to 2 fps and about 400 ms on a nearly still screen, at 2.7 to 14.3 Mb/s. That is 340 to 900 KB a picture. Windows captures only changes, and the hardware encoder gives each picture its share of the bits per second: with 2 pictures a second, half a second's worth each, which then takes 300 ms to arrive. `steady.ts` keeps the rate at 30 a second: on GitHub's Windows a screen with one new line a second went from 1 picture a second to 30, with the software encoder. That this cures the hardware encoder too is inferred, not yet seen on that PC. The tooltip on the numbers in the toolbar shows KB per picture, key frames, data sent again and the encoder.

**0.1.14 compared with 0.1.13 on weak networks** (`npm run bench:weak`): scrolling text at 1920×1080 through TURN, 55 ms round trip, a router that queues up to a second. Two or three runs each, on the same virtual machine. "Late" is the share of pictures more than 300 ms old on arrival.

| The way from the host to the relay | 0.1.13 | 0.1.14 |
|---|---|---|
| 50 Mb/s | 60 fps, 720 to 1080 lines | 59 fps, 1080 lines |
| Drops to 2.5 Mb/s, first 5 s | 22 to 29 fps, 95% within 980 to 1010 ms | 32 to 47 fps, 95% within 440 to 570 ms |
| Back to 50 Mb/s, 10 s later | 43 to 52 fps, 540 to 720 lines | 59 to 60 fps, 1080 lines |
| 3% of the packets lost | 32 to 34 fps | 55 to 57 fps |
| Gone for 0.3 s every 2 s | 28 to 32 fps, 13 to 26% late | 42 to 46 fps, 4 to 6% late |
| 10 Mb/s shared with an upload | 20 to 50 fps, 270 lines | 50 to 52 fps, 1080 lines |

What was wrong and what changed:

- **WebRTC's own shrinking made text dearer.** It starts with two thirds of the size, and text that scrolls by whole pixels then moves by fractions: 7 Mb/s at 720 lines against 4 at 1080. The picture stayed blurred at the full bitrate. `sharpness.ts` keeps the full size as long as it can and then halves it.
- **After a drop WebRTC adds a few per cent a second.** 14 seconds after the network was back, it still used a tenth of it. `RoomTest` makes it test for more every 2 to 8 seconds, which costs a burst of 15 ms.
- **Lost packets counted as a full network**, so a few short dropouts, or an upload beside the session, left a tenth of the bandwidth. That estimator is off now; the one that watches the delay decides (`field-trials.ts`).
- **A lost packet froze the picture for a round trip.** Spare packets (FlexFEC) now rebuild it. Both sides need 0.1.14; browsers and older apps go without.

Still true: an upload that fills the queue of the same router delays the session too, about 160 to 190 ms here. Only the router can put one before the other.

**The blurred picture (0.1.17).** Text stayed at half size for up to a minute after a short shortage, because every burst of movement restarted the wait before growing. That is the likely cause of a real report on 2026-12-25; it was seen in the simulation and fits the screenshot, but the PC kept no record. A still picture costs little, so the full size now comes back after 2 seconds of rest, and `sharpness.ts` remembers which size the same movement needed before. Share of the time at full size, text in bursts over a picture at 1920×1080 (`BENCH_MOTION=terminal npm run bench:weak`):

| After a drop to 1.5 Mb/s, the network has | 0.1.16 | 0.1.17 |
|---|---|---|
| 5 Mb/s again | 75% | 99% |
| 3 Mb/s again | 98% | 92% |

The second row is within what the runs differ by. Constant scrolling at 3 Mb/s still needs the half size. The toolbar says so while it lasts.

**Files beside a session (0.1.17)** (`npm run bench:files`): scrolling text at 1920×1080, software encoding, one run. "Click" is the time until a click arrives.

| Route | File, Mb/s | Pictures a second | Age of a picture, median and 95% | Click, median and 95% |
|---|---|---|---|---|
| One network, no file | | 59 | 31, 45 ms | 1, 3 ms |
| One network, file to the viewer | 192 | 50 | 33, 49 ms | 3, 7 ms |
| One network, file to the host | 242 | 50 | 32, 50 ms | 6, 10 ms |
| Relay, 50 Mb/s, no file | | 57 | 64, 79 ms | 28, 31 ms |
| Relay, 50 Mb/s, file to the viewer | 3.3 | 57 | 64, 81 ms | 29, 32 ms |
| Relay, 50 Mb/s, file to the host | 4.6 | 59 | 64, 79 ms | 29, 43 ms |
| Relay, 6 Mb/s, no file | | 46 | 72, 165 ms | 29, 32 ms |
| Relay, 6 Mb/s, file to the viewer | 3.9 | 47 | 80, 112 ms | 29, 35 ms |

A window per file link grows only while the way back shows no queue (LEDBAT's idea), and holds at most 256 KB on short routes. With more in flight, Chromium's SCTP lost bursts and stood still for up to 1.2 seconds.

**Why a real session showed 276 ms.** One session on 2026-12-25 went from 20 fps and 276 ms to 42 fps and 73 ms within minutes on the same route, while both sides were less than 45 ms from Cloudflare. In the simulation the number jumps the same way, to 230 to 450 ms, for a few seconds after the bandwidth drops, while a steady session never fills the queue by itself. So a short shortage on the PC's upload is the likely cause; it is not proven, because the app kept no record of that moment. The number itself is up to 3 seconds old, and the delay shown counts half of it, one way.

**Why two machines use the relay.** `npm run e2e:routers` shows that two machines connect directly when both routers keep one outside port for UDP, and need the relay as soon as one of them uses another port for every address it calls, as mobile networks and providers that share addresses do. Since 0.1.15 the tooltip on the numbers says which kind each side has, and whether both have IPv6. 

**0.1.21 compared with 0.1.20**, on the same virtual machine, software encoding, runs of both versions in turn.

| | 0.1.20 | 0.1.21 |
|---|---|---|
| A new window through the relay at 50 Mb/s, 57 ms ping (`bench:window`) | 325 to 328 ms | 234 ms |
| Two apps, 1920×1080, fps shown (`bench:desktop`, 2 runs) | 49, 54 | 56, 57 |
| Longest gap between two pictures | 150, 367 ms | 33, 34 ms |
| Click to picture, median | 70, 75 ms | 65, 87 ms |
| Relay, 50 Mb/s: fps, 95% of the pictures younger than (`bench:weak`, 2 runs) | 31 to 41, 97 to 134 ms | 51 to 56, 70 to 79 ms |
| Relay, a router with little memory, 3 Mb/s: pictures over 300 ms old | 32%, 39% | 0%, 1% |
| Relay, gone for 0.3 s every 2 s: over 300 ms old | 6%, 4% | 0%, 3% |

The other weak networks, resting, and files beside a session gave the same within the spread of the runs. Two notes:

- **A network that suddenly drops to 2.5 Mb/s** gives very different numbers from run to run with both versions: 95% of the pictures of the first five seconds are younger than 100 to 730 ms. With the new version's code and only the pacing changed, 8 runs each in turn, the mean was 592 ms at the old factor and 400 ms at the new one. A single run says nothing here.
- **At a steady 2.5 Mb/s** one picture took about 400 ms in two runs of 0.1.21, against 150 to 180 ms in 0.1.20, which had fallen to half the size there. In four more runs of each they were alike.

**Asking the router (0.1.21).** With **Nhờ router mở đường** switched on, a machine whose session has found no direct route for three seconds asks its own router for one port, by NAT-PMP or UPnP, and tells the other side about it as one more address. In `npm run e2e:routers` one such machine is enough for a direct route where both routers use another port for every address, about five seconds after the session has started through the relay. It is off until someone at the machine switches it on, because it changes their router.

- **What is open:** one port per session, only to the socket this session uses, and it is closed with the session. WebRTC answers there only to whoever knows the session's secret. The lease ends after an hour if the app dies; a router that knows no lease is cleaned up when the app closes or at its next start.
- **Who is believed:** only the router this machine goes out through, at a home address. Answers from other devices in the house and addresses that lead elsewhere are ignored.
- **When it cannot help:** the router has it switched off, which many do, or the provider shares one address among many homes. Settings says which it is.
- **Not tested:** real routers. The tests use stand-ins for both ways, and Windows Firewall may still keep strangers' packets out until the app has its yes.

**Why a real session showed 135 ms** with 0.1.14 on both sides: 42 fps, 9.9 Mb/s, through the relay. 9.9 is more than the 8 the picture may take, so it included spare packets, or the relay was not recognised; 0.1.15 closes both gaps. In the simulation a steady session adds about 5 ms of waiting; 30 to 95 ms came for some seconds after the bandwidth dropped. Holding the bitrate 15 % below the last level that had filled a queue was tried for this and showed no gain, so it is not in the code.

**Targets on real machines**, not yet measured: 55 to 60 fps and under 50 ms on one network; over the internet, one round trip more.

## 5. Unattended access

| Situation | Now | What it would take |
|---|---|---|
| Signed in and unlocked | Works for every approved device | |
| Restarted with automatic sign-in | Works if LRemote opens at sign-in | Automatic sign-in weakens the machine |
| Asleep | No. There is an option to keep the machine awake | Wake-on-LAN, later |
| Mac lock screen | Unknown until tried on a real Mac | Possibly a separate pre-login process |
| Windows lock screen | Works once turned on at the PC, for the devices listed there ([how](WINDOWS-SERVICE.md)). Not where Windows asks for Ctrl+Alt+Del first | |
| After a restart, before sign-in | The server runs if its Windows service is on. Controlling that machine: no | A Windows service; on a Mac, a pre-login agent and the `persistent-content-capture` entitlement, which must be requested from Apple. With FileVault on, nothing works before the disk is unlocked |
| Windows administrator prompts, and windows of programs that run as administrator | Work with the same switch. Otherwise Windows ignores the remote mouse everywhere while such a window is in front, and the viewer says so | |

## 6. Keyboard

An app cannot see keys that the local system keeps for itself, so each of these also has an entry in the send-keys menu.

| Keys | Sitting at Windows | Sitting at a Mac |
|---|---|---|
| Alt+Tab, Windows key | Reach the other machine only in full screen | |
| Cmd+Tab, Cmd+Space, Mission Control, screenshots | | Reach the other machine in full screen, if LRemote has the Accessibility permission. Cmd+Option+Esc always stays here. Written against Apple's documentation, never run on a Mac |
| Win+L, Ctrl+Alt+Del | Kept by Windows | Cannot be sent |

**Mouse.** Compared with Microsoft's `MOUSEINPUT` and Apple's `CGEvent` documents: the two side buttons, a wheel step of exactly 120 units and finer steps for trackpads, three lines a step on a Mac, the Mac's own double-click speed, and pinching as Ctrl+wheel (Windows) or Cmd+plus and minus (Mac). The viewer shows the remote pointer's own shape at once; the picture still contains the remote pointer too, a moment behind.

**Still missing:** momentum and rubber-banding when scrolling a Mac, a true pinch gesture there, keeping Caps Lock and Num Lock in step, and media keys.

Ctrl+Alt+Del needs a Windows service, or a signed uiAccess app plus a policy on that PC. None of this table is confirmed on real machines yet.

## 7. Next work, in order

1. Fix whatever the first tests on real Mac and Windows machines show.
2. Unattended access: controlling a PC after a restart, before anyone signs in. See [WINDOWS-SERVICE.md](WINDOWS-SERVICE.md).
3. A direct route where both routers are difficult and neither opens a port when asked: a fixed UDP port on either machine that a person can open in a router by hand.
4. Full colour (4:4:4) for coloured text, as an option, if Chromium's encoders allow it.
5. Covering the controlled PC's screen. It must never outlive a session: an ordinary window only, no change to displays, drivers or power.
6. A virtual display in the size of the viewing device. Needs a display driver on Windows, so its licence and signature decide.
7. Files: folders, carrying on after a broken session, and the phone app. Pictures on the clipboard.
8. Sound, chat, session recording.
9. Updates that install themselves on a Mac too, once there is a Developer ID. See [UPDATES.md](UPDATES.md).

Selling needs more: separating customers' data, payments, signed apps, terms and a security audit. Data already hangs off accounts, so the main step is an organisation layer above the `accounts` table.

## 8. Costs of the next steps

- **Signing the Mac app:** Apple Developer Program, 99 USD a year.
- **Signing the Windows app:** an OV certificate, about 150 to 300 USD a year. Azure Artifact Signing is about 9.99 USD a month but did not accept organisations in Vietnam.
- **Hosting and TURN:** see the [installation guide](vi/INSTALL.md) (Vietnamese).

Read on 2026-12-23 at rustdesk.com/pricing, developer.apple.com/support/enrollment, learn.microsoft.com (code signing options, SendInput, SendSAS) and developer.apple.com/forums/thread/768146.
