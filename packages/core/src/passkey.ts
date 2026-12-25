/** Face ID, a fingerprint or the device's PIN in a browser, through WebAuthn. See who.ts in the protocol package. */
import { fromBase64Url, toBase64Url, type DeviceView, type Passkey, type WhoAnswer } from '@lremote/protocol';

/** Browsers offer it only on a named site over HTTPS, so not at an address like https://192.168.1.10:8787. */
export async function canUsePasskey(): Promise<boolean> {
  if (typeof PublicKeyCredential === 'undefined' || !isSecureContext || /^[\d.]+$|:/.test(location.hostname)) return false;
  return PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().catch(() => false);
}

/** Asks the person once, and gives what the server keeps for this device. Call it from a click. */
export async function makePasskey(device: DeviceView, email: string): Promise<Omit<Passkey, 'sig'>> {
  const made = (await navigator.credentials.create({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rp: { id: location.hostname, name: 'LRemote' },
      user: { id: new TextEncoder().encode(device.id), name: email, displayName: device.name },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
      timeout: 60_000,
    },
  })) as PublicKeyCredential | null;
  const r = made?.response as AuthenticatorAttestationResponse | undefined;
  const key = r?.getPublicKey();
  const alg = r?.getPublicKeyAlgorithm();
  if (!made || !key || (alg !== -7 && alg !== -257)) throw new Error('no usable key');
  return { id: toBase64Url(made.rawId), rp: location.hostname, alg, key: toBase64Url(key) };
}

/** Null when this browser no longer has it. Throws when the person says no. */
export async function answerWithPasskey(k: Passkey, challenge: string): Promise<WhoAnswer | null> {
  if (k.rp !== location.hostname || !(await canUsePasskey())) return null;
  const got = (await navigator.credentials.get({
    publicKey: { challenge: fromBase64Url(challenge), rpId: k.rp, allowCredentials: [{ type: 'public-key', id: fromBase64Url(k.id), transports: ['internal'] }], userVerification: 'required', timeout: 60_000 },
  })) as PublicKeyCredential | null;
  if (!got) return null;
  const r = got.response as AuthenticatorAssertionResponse;
  return { by: 'passkey', data: toBase64Url(r.authenticatorData), client: toBase64Url(r.clientDataJSON), sig: toBase64Url(r.signature) };
}
