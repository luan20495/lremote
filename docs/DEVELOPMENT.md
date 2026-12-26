# Development guide

## Setup

Node 22.12 or later (Node 24 for the phone app's Capacitor tools). No Docker or PostgreSQL is needed for development.

```bash
npm install
npm run build      # protocol, core, server, simulator, web, desktop, in that order
```

| Command | What it does |
|---|---|
| `npm run server` | Server on http://localhost:8787, data in `apps/server/data` |
| `npm run sim` | Simulated computer for that server. Development only: it approves every device |
| `npm run desktop` | Desktop app from source |
| `WEB_DIR=../web/dist npm run server` | The server also serves the built web app |
| `TLS=self HOST=0.0.0.0 npm run server` | Reachable on the local network with a self-signed certificate |

Server settings are environment variables, listed in `apps/server/src/config.ts`. The app-embedded server reads `server.env.txt` in the app's data folder.

`TUNNEL_PORT` opens a second listener on `127.0.0.1` for a tunnel client on the same machine. Everything on it counts as coming from the internet. The app-embedded server always opens it on 8788.

## Tests

| Command | Covers | Needs |
|---|---|---|
| `npm run lint` | Mistakes, forgotten promises, React hooks and the style rules. Needs a build first, for the types | Nothing |
| `npm test` | Protocol, core (gestures, typing and zoom included), desktop input, web keyboard and server | Nothing. `TEST_DATABASE_URL` runs the server tests on a real PostgreSQL |
| `npm test -w @lremote/desktop` | Input conversion for Mac and Windows, storing received files | Nothing |
| `npm test -w @lremote/web` | What fingers on the on-screen keyboard send | Nothing |
| `npm run e2e:sim` | A full session against the simulator | A display, or Xvfb on Linux |
| `E2E_NO_WS=1 npm run e2e:sim` | The same with WebSocket blocked | Same |
| `npm run e2e:desktop` | Two real desktop apps controlling each other | Linux with Xvfb, openbox and xterm |
| `E2E_LOCAL=1 npm run e2e:desktop` | The same with the server inside the app | Same |
| `npm run bench:net` | fps and latency on simulated networks. `BENCH_ROUTES=1`: whether TURN traffic is counted right, and a direct route over IPv6 (skipped where the kernel has no IPv6) | Linux, root, gcc, iproute2, coturn, Xvfb |
| `npm run bench:rest` | What a session through TURN sends in use, at rest and hidden, and how fast it is back. `BENCH_MOTION=still` is a nearly still page | Same |
| `npm run e2e:routers` | Which pairs of home routers let two machines connect directly, also when one of them opens a port on request, and whether the viewer names the reason when they do not | Same, and iptables |
| `npm run e2e:listen` | Listens in on whole sessions, direct and relayed: every packet, and everything in front of the server where the encryption of the web ends. Fails if a password, typed or copied text, a file or the picture can be read. `E2E_ONLY=direct\|relay` | Same |
| `npm run e2e:access` | The server behind an imitation of Cloudflare Access (`E2E_BROWSER=electron` where there is no Chromium): a new desktop app gets its code in a window of its own, a browser needs one every day, known apps none |
| `npm run e2e:update` | The whole round of an update with two real versions, see [UPDATES.md](UPDATES.md) | Linux with Xvfb |
| `npm run e2e:tunnel` | The app runs a stand-in for Cloudflare's program by itself | Same |
| `npm run bench:weak` | How old each picture is on arrival, fps and sharpness while the network turns weak and strong again. `BENCH_ONLY=<pattern>` picks steps, `BENCH_TRACE=1` prints every second, `BENCH_MOTION=video` shows a film instead of text, `terminal` a terminal over a picture | Same |
| `npm run bench:window` | How long a window that opens takes to reach the viewer through the relay | Same |
| `npm run bench:files` | What a file costs the picture and the pointer, and how fast it goes, directly and through a relay. `BENCH_RELAY=1` skips the direct part | Same |
| `npm run bench:viewers` | Processor time and upload of the controlled machine with one to three devices. `E2E_TURN_URLS` and `E2E_TURN_SECRET` send everything through a relay | Linux, Xvfb |
| `npm run bench:desktop` | fps, latency, pointer and processor use of two real desktop apps. `BENCH_ROOT=<built checkout>` measures another version | Linux with Xvfb and openbox |
| `npm run selftest -w @lremote/desktop` | Pointer movement on the machine you sit at | A real desktop |

`E2E_SHOTS=<folder>` saves screenshots and `E2E_LOG=1` prints the apps' logs. For the desktop test, `E2E_GRACE=45000` waits the real 45 seconds in the test without a message link, `E2E_REPEAT=<n>` ends and reconnects the session n times to catch rare failures, and `E2E_DISPLAY=<n>` picks the first of the two virtual displays, so several runs can go side by side. The web and phone apps have their own tests; see their READMEs.

The `Check` workflow (`.github/workflows/check.yml`) runs by itself: lint, types and unit tests on Linux, for pull requests and `main`. `Network routes` does too, only when `e2e/net` or its own file changes.

The `Windows service` workflow (`.github/workflows/windows-service.yml`, manual) installs the server as a service on a real Windows and checks permissions, restarts, updates and removal. The `Windows installer` workflow (`.github/workflows/windows-installer.yml`, manual) builds the installers of an older commit and of this one, and `e2e/windows-installer.e2e.mjs` takes the path a person takes with them: install, become the server, update, turn on the service, connect a second machine, uninstall, install again. On Linux that script runs without arguments, with a stand-in for the installers. The `Windows input` workflow (`.github/workflows/windows.yml`, manual) runs `e2e/windows.e2e.mjs` on a real Windows desktop: two apps, clicks, the title bar and its buttons, the sign, side buttons, exact wheel steps, windows with higher rights, with and without the helper for them, and the picture rate. `only` repeats the steps whose names match a pattern. Give it the full id of an older commit to compare. No automated test covers real Mac input. Follow the [same-network checklist](vi/SAME-NETWORK-TEST.md) (Vietnamese) for that.

## Packaging

| Command | Where | Status |
|---|---|---|
| `tools/pack-linux.sh win`, `mac-arm64`, `mac-x64` | Linux | Produces the unsigned test builds in use today. Its header lists the tools it needs in `~/pack` |
| `npm run dist:win -w @lremote/desktop` | Windows | Configured, never run |
| `npm run dist:mac -w @lremote/desktop` | macOS | Configured, never run. Needs a Developer ID for signing and notarisation |
| `docker compose --env-file .env up -d --build` in `deploy/` | A Linux server | Syntax checked only, never deployed |

## Releasing a test build

1. Raise `version` in `apps/desktop/package.json` and run `npm install` to update the lockfile.
2. Run every test above on the final code.
3. Commit, and merge into `main` as one squashed commit. Wait for its checks.
4. Build all three packages from that commit on `main`, never from a branch, and check that each archive opens. Name the commit in the README's Status.
5. Ship the Windows installer inside a zip, because browsers may rename a bare `.exe`.
6. Say in the release notes what was tested, on which machine, and what was not.

Installing over an older version keeps the account and the devices. macOS may ask for its permissions again, because the test builds are not signed.

## The old name

The app was called NoiDesk until 0.1.2, and its internal names changed in 0.1.5. Devices update at different times, so everything another machine sees changes in steps. Otherwise an updated Mac would be signed out by a server that is not updated yet.

| Step | When | What |
|---|---|---|
| 1. Accept both names | Done in 0.1.5 | Signatures are accepted under `lremote` and `noidesk`, and still made under `noidesk`. The server allows the origins `app://lremote` and `app://noidesk`; the desktop app still uses the second |
| 2. Use the new name | Once every device runs 0.1.5 or later | Set `SIGNS_AS` to `lremote`. Change `ORIGIN` in `apps/desktop/src/main/windows.ts`; the device key lives under the old origin, so hand it over first, or people must sign in again |
| 3. Drop the old name | Before selling, on installations without older devices | Remove `noidesk` from `SignedName` and the server's origins. Approvals signed before step 2 stop counting, so existing accounts must approve their devices again |

These stay for good, because changing them helps nobody: `noidesk-code-v1`, which keeps device codes the same, and the installer's `guid`, which makes Windows see an update instead of a second program.

Data moves by itself: the desktop app copies `NoiDesk` to `LRemote` in the user's application data, reads every file back, and leaves the old folder with a `MOVED.txt`. That folder still holds the server's key and the device key as they were, so delete it by hand once the new version works. Browsers move their key and settings to the new names.

`OLD=<built checkout of the older version> node e2e/upgrade.e2e.mjs` upgrades a server, a second PC and a signed-in browser one at a time, and checks that nobody has to sign in or be approved again.
