import { isSetUpHere } from './passkeys';

export const OFFER_KEY = 'kc_offer_passkey';
export const NEVER_KEY = 'kc_passkey_offer_off';

/** Called after somebody typed their password. */
export function offerPasskey() {
  if (localStorage.getItem(NEVER_KEY) !== '1' && !isSetUpHere()) sessionStorage.setItem(OFFER_KEY, '1');
}
