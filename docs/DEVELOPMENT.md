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
| `npm test` | Protocol and server | Nothing. `TEST_DATABASE_URL` runs the server tests on a real PostgreSQL |
| `npm test -w @noidesk/desktop` | Input conversion for Mac and Windows | Nothing |
| `npm run e2e:sim` | A full session against the simulator | A display, or Xvfb on Linux |
| `E2E_NO_WS=1 npm run e2e:sim` | The same with WebSocket blocked | Same |
| `npm run e2e:desktop` | Two real desktop apps controlling each other | Linux with Xvfb, openbox and xterm |
| `E2E_LOCAL=1 npm run e2e:desktop` | The same with the server inside the app | Same |
| `npm run bench:net` | fps and latency on simulated networks | Linux, root, gcc, iproute2, coturn, Xvfb |
| `npm run selftest -w @noidesk/desktop` | Pointer movement on the machine you sit at | A real desktop |

`E2E_SHOTS=<folder>` saves screenshots and `E2E_LOG=1` prints the apps' logs. For the desktop test, `E2E_REPEAT=<n>` ends and reconnects the session n times to catch rare failures, and `E2E_DISPLAY=<n>` picks the first of the two virtual displays, so several runs can go side by side. The web and phone apps have their own tests; see their READMEs.

No automated test covers real Mac or Windows input. Follow the [same-network checklist](vi/SAME-NETWORK-TEST.md) (Vietnamese) for that.

## Packaging

| Command | Where | Status |
|---|---|---|
| `tools/pack-linux.sh win`, `mac-arm64`, `mac-x64` | Linux | Produces the unsigned test builds in use today. Its header lists the tools it needs in `~/pack` |
| `npm run dist:win -w @noidesk/desktop` | Windows | Configured, never run |
| `npm run dist:mac -w @noidesk/desktop` | macOS | Configured, never run. Needs a Developer ID for signing and notarisation |
| `docker compose --env-file .env up -d --build` in `deploy/` | A Linux server | Syntax checked only, never deployed |

## Releasing a test build

1. Raise `version` in `apps/desktop/package.json` and run `npm install` to update the lockfile.
2. Run every test above on the final code.
3. Build all three packages and check that each archive opens.
4. Ship the Windows installer inside a zip, because browsers may rename a bare `.exe`.
5. Say in the release notes what was tested, on which machine, and what was not.

Installing over an older version keeps the account and the devices. macOS may ask for its permissions again, because the test builds are not signed.
