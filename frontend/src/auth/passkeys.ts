/**
 * Sign in with a fingerprint, a face or the device's screen lock (WebAuthn).
 *
 * The browser's own JSON helpers are newer than some tablets this app runs on, so the
 * few fields are converted here.
 */
import { api } from '../api/client';
import { deviceName } from '../utils/device';

export interface PasskeyDevice {
  id: string;
  name: string;
  created_at: string;
  last_used: string | null;
}

export interface PasskeyList {
  passkeys: PasskeyDevice[];
  /** How this account shows it is really them before a device is added. */
  needs: 'password' | 'google' | 'google_pin';
  google_recent: boolean;
}

const HERE_KEY = 'kc_passkey_here';

export const isSetUpHere = () => localStorage.getItem(HERE_KEY) === '1';

export function toBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const text = atob(base64url.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

export function toBase64url(buffer: ArrayBuffer): string {
  let text = '';
  for (const b of new Uint8Array(buffer)) text += String.fromCharCode(b);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function toJson(credential: PublicKeyCredential, response: Record<string, ArrayBuffer | null>) {
  return {
    id: credential.id,
    rawId: toBase64url(credential.rawId),
    type: credential.type,
    clientExtensionResults: {},
    response: Object.fromEntries(Object.entries(response).flatMap(([k, v]) => (v ? [[k, toBase64url(v)]] : []))),
  };
}

export async function signInWithPasskey(): Promise<{ access_token: string; refresh_token: string }> {
  const { data: o } = await api.post('/auth/passkeys/login/options');
  const credential = (await navigator.credentials.get({
    publicKey: { challenge: toBytes(o.challenge), rpId: o.rpId, timeout: o.timeout, userVerification: 'required' },
  })) as PublicKeyCredential;
  const r = credential.response as AuthenticatorAssertionResponse;
  const res = await api.post('/auth/passkeys/login/verify', {
    credential: toJson(credential, {
      clientDataJSON: r.clientDataJSON,
      authenticatorData: r.authenticatorData,
      signature: r.signature,
      userHandle: r.userHandle,
    }),
  });
  localStorage.setItem(HERE_KEY, '1');
  return res.data;
}

interface JsonCredential {
  id: string;
}

/** `secret`: the password, or the PIN of a parent who signs in with Google. */
export async function addPasskey(secret: string): Promise<void> {
  const { data: o } = await api.post('/auth/passkeys/register/options', { secret });
  const credential = (await navigator.credentials.create({
    publicKey: {
      rp: o.rp,
      user: { ...o.user, id: toBytes(o.user.id) },
      challenge: toBytes(o.challenge),
      pubKeyCredParams: o.pubKeyCredParams,
      timeout: o.timeout,
      attestation: 'none',
      authenticatorSelection: o.authenticatorSelection,
      excludeCredentials: (o.excludeCredentials as JsonCredential[]).map((c) => ({ type: 'public-key', id: toBytes(c.id) })),
    },
  })) as PublicKeyCredential;
  const r = credential.response as AuthenticatorAttestationResponse;
  await api.post('/auth/passkeys/register/verify', {
    credential: toJson(credential, { clientDataJSON: r.clientDataJSON, attestationObject: r.attestationObject }),
    name: deviceName(),
  });
  localStorage.setItem(HERE_KEY, '1');
}
