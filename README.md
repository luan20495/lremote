<img src="brand/icon-rounded.svg" alt="LRemote" width="72" height="72">

# LRemote

Remote control for Mac and Windows. Install the app, sign in to one account, and your devices see and control each other from a Mac, a PC, a phone, a tablet or a browser.

What changed in each version, for the people who use it: [`docs/vi/releases`](docs/vi/releases) (Vietnamese, from 0.1.21 on).

This page is the starting point for anyone taking over the project. Longer detail lives in [`docs/`](docs).

- [Status](#status)
- [Architecture](#architecture)
- [Repository layout](#repository-layout)
- [Getting started](#getting-started)
- [Rules](#rules)
- [Product decisions](#product-decisions)
- [Running the server](#running-the-server)
- [Known limits and next work](#known-limits-and-next-work)

## Status

As of 2026-12-26, desktop version 0.1.21, not packaged yet. The packages of 0.1.20 are built from the commit on `main` titled "feat: ask who is there at every session start (0.1.20)", those of 0.1.19 from the one titled "feat: prove the password instead of sending it (0.1.19)", those of 0.1.18 from `60729ab`, those of 0.1.17 at `262ded0` and of 0.1.16 at `95aa0c7`. Earlier ones came from `f01dd77` (0.1.13), and from `7b64c59` (0.1.14) and `f159173` (0.1.15) on the branch `fix/relay-delay`, which `main` contains as one commit a version. The project is an unsigned internal test build. It was called NoiDesk until 0.1.2. A few names that other machines see still say `noidesk`, on purpose; [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md#the-old-name) says which and when they can go.

| Part | Tested on real devices | Tested only on Linux in the cloud |
|---|---|---|
| Windows app | Installs, opens, runs the server, creates the account. Clicking and typing in other apps from an iPhone browser | Clicking LRemote's own window, fixed in 0.1.6, and the shrinking sign, fixed in 0.1.7: both confirmed on GitHub's Windows Server 2025, not yet on a PC. Upgrading from 0.1.4, with Wine and between real Linux builds |
| Controlling a Windows PC from an iPhone browser on the same Wi-Fi | Works, direct route | |
| Windows service that runs the server at boot | Nothing yet | Installing, restarting after a crash, updating, rolling back and removing, in Wine and on GitHub's Windows Server 2025, which also confirmed the permissions and the firewall rules. Setup.exe there too: updating from 0.1.7, turning the service on and off with the app's buttons, uninstalling and installing again. Not yet: the administrator prompt, a real restart, Windows 10 and 11 |
| Administrator windows, administrator prompts and the lock screen of a Windows PC | Nothing yet | On GitHub's Windows Server 2025 with the real service: clicking and typing with an administrator window in front, unlocking by typing the password, answering a prompt, and refusing every other program. Not yet: Windows 10 and 11, PCs with several displays |
| Mac app | Opens on a Mac, signs in, controls a PC (0.1.9). Being controlled: not yet | Packaging. The system shortcuts of 0.1.10 have never run on a Mac |
| Desktop to desktop control | Mac to Windows 11 through TURN with 0.1.9: works with hardware encoding, but 1 to 2 fps and about 400 ms on a still screen, and no input while an administrator's window was in front. 0.1.10 addresses both; not yet confirmed there | Full sessions between two Linux builds: picture, mouse, keys, clipboard, full screen, reconnecting, revoking |
| Web app | Controls a PC from an iPhone over the internet; clicks and typing with the iPhone keyboard work (0.1.12) | Full sessions in Chromium and Electron. Its own on-screen keyboard (0.1.13) and new interface (0.1.16) have run on an emulated iPhone and iPad only |
| Several devices controlling one machine (0.1.16) | Nothing yet | Three apps on Linux and on GitHub's Windows Server 2025: typing, dragging, leaving, the sign, administrator windows and unlocking with two devices connected |
| Files both ways, long clipboard text, full control asked once (0.1.17) | Nothing yet | Two apps on Linux and on GitHub's Windows Server 2025, the web app in Chromium; updating from 0.1.16 with the real installers. Not yet: a Mac, and the Windows prompt itself, which GitHub's machines answer by themselves |
| Second step, password for account changes, notices, daily web sign-in (0.1.18) | Nothing yet | Apps on Linux, the web app in Chromium; the server alone against floods of sign-ins and silent connections; updating from 0.1.17 with the real installers on GitHub's Windows Server 2025; the packaged Mac app starts and signs in on GitHub's Mac (arm64). Not yet: controlling a Mac, and the Windows prompt itself |
| Signing in without sending the password (0.1.19) | Nothing yet | All apps on Linux; updating from 0.1.17 and 0.1.18. A listener in front of the server and one on the network find nothing of a session or the password (`npm run e2e:listen`). The machine that is controlled can be reached again within seconds after its server restarts, and says so in its window while it cannot |
| Asking who is there at every session start (0.1.20) | Nothing yet | All apps on Linux with the password, the web app in Chromium with an imitated Face ID; that a Mac without Touch ID asks for its password, seen on GitHub's Mac. Not yet: a real Face ID, Touch ID and Windows Hello |
| Cloudflare's code by email before the web page (0.1.20) | Nothing yet | An imitation of Cloudflare's door with real signatures: a new desktop app, a browser over several days, mistakes in the setup (`npm run e2e:access`). Not yet: Cloudflare itself |
| Large screens on two capture threads, faster large pictures through the relay, the panel with all figures (0.1.21) | Nothing yet | Two apps on Linux with a 3840×2160 virtual display; simulated networks ([measurements](docs/DESIGN.md#measurements)). Not yet: a real graphics card, whose capture may behave differently |
| Asking the router for a direct route (0.1.21, off by default) | Nothing yet | Stand-ins for a router with NAT-PMP and one with UPnP (`npm run e2e:routers`). Not yet: any real router, Windows Firewall |
| Updates from the app (0.1.21, off until a key is made) | Nothing yet | The whole round on Linux with a script in place of the Windows installer (`npm run e2e:update`). Not yet: the real installer, a Mac |
| The app runs the Cloudflare tunnel (0.1.21, off by default) | Nothing yet | A stand-in for `cloudflared` on Linux (`npm run e2e:tunnel`). Not yet: the real program, Windows |
| Updating from 0.1.20 to 0.1.21, back and forward again | Nothing yet | Two apps and a signed-in browser on Linux, one machine at a time (`e2e/upgrade.e2e.mjs`). Not yet: the real installers |
| Phone and tablet app | Nothing yet | Full sessions in a touch-emulating browser. Opens to its sign-in screen on an Android emulator and the iPhone and iPad Simulators |
| Internet route | A real Cloudflare Tunnel and Cloudflare TURN between two networks, 57 to 81 ms (0.1.9) | Simulated networks with a local coturn. The traffic limit, against an imitation of Cloudflare |

Does not work yet: controlling a PC before someone signs in, sending folders, files in the phone app, pictures on the clipboard and sound.

## Architecture

```
controlling device ── HTTPS + WebSocket ── server ── controlled machine
        └────────── WebRTC: picture, mouse, keys ──────────┘
```

The server handles accounts and introductions only. A running session does not need it: it goes on while the server is away. Picture and input travel over WebRTC, directly between the two machines or through a TURN relay, and are encrypted end to end.

| Choice | Why |
|---|---|
| Our own core, not RustDesk | RustDesk is AGPL-3.0, so a modified version would have to be published. The product may later be sold as closed source |
| TypeScript everywhere | One protocol and core shared by server, desktop, web and phone |
| WebRTC | Encryption, congestion control and NAT traversal are built in |
| Electron | Chromium brings screen capture and hardware encoding to Mac and Windows |
| koffi for native calls | Reaches `SendInput` and `CGEvent` without a compiler on the build machine |
| NestJS with PostgreSQL or embedded PGlite | The same server runs inside the desktop app or on a hosted machine |
| Capacitor for phones | Reuses the core instead of a second implementation of the protocol |

[docs/DESIGN.md](docs/DESIGN.md) covers the alternatives, the security model and the measurements. [docs/PROTOCOL.md](docs/PROTOCOL.md) is the contract between all parts.

## Repository layout

| Folder | Contents | Owner |
|---|---|---|
| `packages/protocol` | Data types, signatures, trust chain, key tables, password rules | Core |
| `packages/core` | Client, viewer session and host session, shared by every app. `@lremote/core/touch`: finger control and typing with a phone's keyboard, shared by the web and phone apps | Core |
| `apps/server` | Accounts, devices, handshake relay, TURN credentials | Core |
| `apps/desktop` | Mac and Windows app | Core |
| `apps/web` | Browser controller | Web |
| `apps/mobile` | iPhone, iPad and Android controller | Mobile |
| `tools`, `e2e`, `deploy` | Simulator, packaging, end-to-end tests, hosting files | Core |
| `brand` | The logo: a symbol only, never with a word beside it | Core |
| `docs` | Technical documents in English; user guides in Vietnamese under `docs/vi` | Core |

Owners are the three work streams. A change in someone else's folder goes through its owner. The core owner also keeps the root `package.json` and lockfile.

## Getting started

Node 22.12 or later.

```bash
git clone https://github.com/luan20495/lremote.git && cd lremote
npm install
npm run build
npm run server     # http://localhost:8787
npm run sim        # in a second terminal: a simulated computer
npm run desktop    # in a third terminal: the desktop app
```

```bash
npm test             # protocol, core, desktop input and server
npm run e2e:sim      # a full session against the simulator
npm run e2e:desktop  # two desktop apps; Linux with Xvfb, openbox and xterm
```

Packaging, release steps, all test options and what has never been run are in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Rules

**Language.** Everything in code and Git is standard international English: branches, commits, pull requests, comments, notes, logs, tests, technical documents and all names. Text shown to app users is Vietnamese, and so are the guides in `docs/vi`.

**Branches.** `main` always builds and passes its tests. Work on short branches named `type/short-description`, such as `feat/file-transfer` or `fix/stuck-shift-key`.

**Commits.** [Conventional Commits](https://www.conventionalcommits.org): `type(scope): summary`, in the imperative, up to 72 characters. Types: `feat`, `fix`, `docs`, `refactor`, `test`, `build`, `ci`, `chore`. Scopes: `protocol`, `core`, `server`, `desktop`, `web`, `mobile`. Example: `fix(core): release held keys when focus is lost`. Never rewrite history that has been pushed without the owner's word.

**Checks.** `npm run lint` must pass. The `Check` workflow runs it with the types and unit tests for every pull request and every push to `main`, on Linux only. `Network routes` also runs by itself, only when its own files change. The other end-to-end tests and all Windows and Mac workflows are started by hand, because Windows minutes count double and Mac minutes ten times.

**Pull requests.** One topic each. Describe the behaviour before and after, how it works, and what was tested and where. Refactors change no behaviour. Merge by squashing once the checks pass.

**Code** (the core team's proposal, not yet confirmed by the owner)**.** Strict TypeScript, ES modules, 2 spaces, single quotes; [eslint.config.mjs](eslint.config.mjs) enforces most of it. Give a reason beside every rule you switch off. Keep a file to one job and split it before it passes about 400 lines. What two apps need goes into `packages/core`, never copied. Prefer the platform and existing helpers to new dependencies. Comments explain why, not what. Validate everything that arrives from the network.

**Releases.** Finish and test, commit, merge into `main`, and only then build the installers, from that commit on `main`. The steps are in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md#releasing-a-test-build).

**Tests before merging.** Run `npm test` and the end-to-end test of whatever you touched. A bug fix comes with a test that failed before it. State measured numbers with the machine they came from, and never describe an untested part as working.

**Protocol.** Changes stay backward compatible: add optional fields, and ignore unknown ones. Raise `PROTOCOL_VERSION` only when old and new apps can no longer talk. Log every change in section 9 of `docs/PROTOCOL.md`.

**Security.** These hold for every change:

- A new device needs approval from an existing one, after a person compares its code.
- The controlled machine checks the signed trust chain itself and never relies on the server's word.
- A visible sign with a stop button shows for the whole session. There is no hidden mode.
- A remote session cannot widen its own rights.
- No secrets in the repository, logs or test data: no passwords, tokens, recovery codes, personal data or home network addresses.

**Licences.** New libraries must allow closed-source sale: MIT, BSD, ISC, 0BSD or Apache-2.0. No GPL, LGPL, AGPL or source-available licences without the owner's approval. The current production libraries all use the allowed licences.

## Product decisions

Made by the product owner. Do not reverse them without asking.

| Date | Decision |
|---|---|
| 2026-12-23 | One account; every device on it sees and controls the others. Controlling Mac and Windows comes first |
| 2026-12-23 | Internal use first, selling later, so the core is our own |
| 2026-12-24 | Works both on the same network and over the internet, as smooth and fast as possible |
| 2026-12-24 | After the first version: unattended access, then file transfer |
| 2026-12-24 | Use it over the internet without renting a server |
| 2026-12-24 | Approved devices connect without anyone pressing allow. Each machine can opt out |
| 2026-12-24 | Passwords need at least 6 characters |
| 2026-12-24 | Full screen, a mouse mode and a touch mode, and key rows that match Windows or Mac |
| 2026-12-24 | Everything in code and Git is in English |
| 2026-12-24 | The rules above for branches, commits, pull requests and licences |
| 2026-12-24 | The app is called LRemote. The logo is the teal symbol with two linked points, without any word |
| 2026-12-24 | The internet route is a Cloudflare Tunnel to the machine that runs the server, under a domain of one's own ([guide](docs/vi/INTERNET.md)) |
| 2026-12-24 | Cloudflare must never cost money: relayed traffic stops at 900 GB in 31 days, and direct routes go on |
| 2026-12-24 | The right password always gets a new device as far as the waiting list, from the internet too. One approval, with the codes compared, lasts for good |
| 2026-12-24 | Remote control works on every window, administrator ones included, through the Windows service. Then administrator prompts and the lock screen. All behind one switch that someone at the PC turns on (0.1.12) |
| 2026-12-25 | A session stays smooth on a weak network: sharpness gives way first and comes back by itself, and no change may cost money ([measurements](docs/DESIGN.md#measurements), 0.1.14) |
| 2026-12-25 | A session rests when nobody uses it: after 5 or 10 minutes, or never ("Vĩnh viễn"), as each person chooses on each device. Resting means a few pictures a second, and none while the window is hidden. "Never" holds for a hidden window too. The first input brings everything back (0.1.15) |
| 2026-12-25 | The code is cleaned up and everything up to 0.1.13 is on `main`: shared touch code, shorter files, a linter |
| 2026-12-25 | Several devices control one machine at the same time, freely, without pushing each other out ([rules](docs/DESIGN.md#several-devices-at-once), 0.1.16) |
| 2026-12-25 | The PC is asked for full control once, by the app itself, like TeamViewer: administrator windows, prompts and the lock screen. The Windows prompt stays the person's to answer, it can be switched off, and a new device still needs its one approval ([how](docs/WINDOWS-SERVICE.md), 0.1.17) |
| 2026-12-25 | Files go both ways between two machines. They never cost money: through the relay they share the picture's limit and the 900 GB (0.1.17) |
| 2026-12-25 | Next, in this order of care: a direct route, full colour for text, covering the PC's screen (it must never stay covered after a session), a virtual display. Nothing is bought without asking |
| 2026-12-25 | Order of a release: finish and test, commit, merge into `main`, and only then build the installers, from that commit on `main` |
| 2026-12-25 | The repository is public. Nothing about anyone's machines, addresses, networks or accounts goes into code, documents, test data, commits or workflow logs; examples use `example.com` and the addresses reserved for documentation. It has no licence, so nobody may reuse the code; adding one is the product owner's decision |
| 2026-12-25 | Security before new features: the encryption both ways is tightened as far as it goes. A second step for new devices, the web app asks the password once a day, and later Face ID or a fingerprint at the start of every session and Cloudflare's code by email in front of the web page ([security](docs/DESIGN.md#3-security), first part in 0.1.18) |
| 2026-12-25 | A face, a fingerprint or a password at the start of every session, asked on the controlling device. On by default; each machine can switch it off (0.1.20) |
| 2026-12-25 | The web app asks for Cloudflare's code by email once a day. The apps on approved machines do not (0.1.20) |
| 2026-12-26 | 0.1.21: smoother on large screens and through the relay, a direct route without changing the router by hand, a button for updates on Windows and Mac, the tunnel without a command window. No fixed signature for the Mac yet, so macOS may ask for its permissions again after each installation |
| 2026-12-24 | The web app draws its own keyboard on phones and tablets, one made for Windows and one for Mac, chosen by the machine being controlled. The phone's keyboard stays one key away ([rules](apps/web/README.md#on-screen-keyboard), 0.1.13) |

## Running the server

The desktop app can act as the server for one household or office. Keep it running in the tray; the window may be closed. It restarts by itself if it crashes, but starts only after someone signs in to Windows or macOS.

| Server process, Node 22 on Linux | Value |
|---|---|
| Memory, first start | About 560 MB, then 475 to 530 MB |
| Memory, restart with existing data | About 340 to 375 MB |
| Processor when idle | 0.2 to 0.5% of one core |
| Data folder | About 40 MB |

In a 10-minute run that opened and closed 2,423 sessions, memory stayed between 527 and 531 MB. Growth over days has not been measured. Not measured: Windows, the app's own windows, and the load during a session.

To reach it from the internet, follow [docs/vi/INTERNET.md](docs/vi/INTERNET.md) (Vietnamese), after reading the security section of [docs/DESIGN.md](docs/DESIGN.md).

## Known limits and next work

1. Finish the first tests on real Mac and Windows machines and fix what they show. If it is not smooth enough, rewrite only capture and encoding natively.
2. Unattended access. The server can already start with Windows, before anyone signs in ([how](docs/WINDOWS-SERVICE.md)). Still open: the sign-in screen after a restart.
3. The phone app cannot answer who is there yet, so it comes in as an app from before 0.1.20 does, and it has no way to get Cloudflare's code. Both come before anyone is given that app.
4. A direct route through a port that a person opens in a router by hand, full colour for text, covering the controlled PC's screen, a virtual display ([details](docs/DESIGN.md#7-next-work-in-order)).
5. Signed builds. Then a Mac can replace the whole app by itself and keep its permissions ([updates](docs/UPDATES.md)).

[docs/DESIGN.md](docs/DESIGN.md) lists every known limit with what it would take to lift it, and the costs of signing and hosting.
