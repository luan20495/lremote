# Updates

From 0.1.21 on, the desktop app can fetch and install a newer version when someone presses a button. This file says how an update is checked, how to release one, and what is still missing.

**Status:** the code is there and tested on Linux. It stays switched off until `UPDATE_KEYS` in `apps/desktop/src/main/update/keys.ts` holds a key. Versions up to 0.1.20 have no button, so 0.1.21 itself is installed by hand.

## What the app does

1. It asks `https://github.com/luan20495/lremote/releases/latest/download/update.json` 20 seconds after the start and every six hours, unless **Báo khi có bản mới** is off in Settings. The request carries no account, no device and no cookie.
2. It believes the answer only when one of the keys built into the app has signed it, and only a version higher than its own. GitHub, the network and whoever holds the GitHub account cannot make an app take anything without the key.
3. Nothing is fetched before a press. The file must have the size and SHA-256 from the signed text, checked while it comes in and once more before it is used.
4. What happens then depends on the system. Accounts, devices and settings stay where they are.

| System | After the check | If it fails |
|---|---|---|
| Windows | The app starts the new installer without a window and without administrator rights, closes, and opens again as the new version | A failed or changed download leaves the old version in place. After that it is an ordinary installation; an older installer goes back |
| Mac | The file lies in the downloads folder, Finder shows it, and the app says what to do: quit, open it, drag it into Applications. macOS may ask for its permissions again, as after every unsigned build | The old app stays until the person replaces it |

**Why a Mac does not update by itself.** An app that swaps its own code has to keep that code where it can write, and there every other program of the same person can write too. Such a program could then use the screen recording and control rights that the person gave to LRemote. This was built, reviewed and taken out again before 0.1.21. With a Developer ID the usual way for a Mac opens up: replacing the whole signed app, which keeps its permissions.

A Windows PC with **Điều khiển đầy đủ** or the server's service asks for a yes from Windows once after an update, as with any installation. Someone must sit at the PC for that.

## Signing updates

The key is the only thing that makes the apps accept an update. Whoever has it and the GitHub account can run code on every Windows PC with LRemote whose person presses the button.

- Make it once, on the machine of whoever releases: `node tools/update-key.mjs D:\keys\lremote-update.key`. It asks for a password, seals the key with it, and puts the public half into `keys.ts`.
- Keep the file out of this repository, chats, mail and cloud folders, with a copy on a USB stick. If it is lost, the apps out there accept no more updates, and everybody installs one version by hand.
- To change the key, run the tool again with a new file. The list then holds both. Sign with the old key until every app has the version with both, then remove the old one.

## Releasing

After the packages are built from `main` (see [DEVELOPMENT.md](DEVELOPMENT.md)), put these into one folder:

| File | From |
|---|---|
| `LRemote-<version>-Setup.exe` | `tools/pack-linux.sh win`; take it out of its zip |
| `LRemote-<version>-Mac-AppleSilicon.zip` | `tools/pack-linux.sh mac-arm64` |

Then, on the machine with the key:

```bash
npm run build
node tools/sign-update.mjs D:\keys\lremote-update.key notes.txt <folder>
```

It writes `update.json` and refuses a key the app does not know, a file of another version and a wrong password. Make a GitHub release with the tag `v<version>` and upload everything in the folder. Until a release with `update.json` is the latest one, the apps say that they could not look.

## What this does not cover

- Whoever controls the release page can hold updates back by leaving an old `update.json` there. The app then says that there is nothing new.
- Someone at the machine, or a program that runs as them, can install anything by hand, with or without this.

## Tests

`npm test -w @lremote/desktop` covers the format, signatures and versions. `npm run e2e:update` goes the whole round on Linux, including a stranger's signature and a changed file, with a script in place of the Windows installer. Not tested: the installer started by the app on a real Windows, and the button on a real Mac.
