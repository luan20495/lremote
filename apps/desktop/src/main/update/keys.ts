/**
 * Public halves (Ed25519, 32 bytes, base64url) of the keys that may sign an update. The private half never comes near
 * this repository; see "Signing updates" in docs/UPDATES.md. While the list is empty the app offers no updates at all. Two entries at a time make
 * it possible to change the key: ship the new one first, sign with it from the version after.
 */
export const UPDATE_KEYS: readonly string[] = [];
