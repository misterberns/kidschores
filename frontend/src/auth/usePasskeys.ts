import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { isEmbedded } from '../utils/embedded';

const canAsk = () => typeof window.PublicKeyCredential === 'function' && window.isSecureContext && !isEmbedded();

/** A passkey belongs to one web address. Anywhere else, inside another site's frame, or
 *  in a browser without them, the app doesn't mention them. */
export function usePasskeysWorkHere(): boolean {
  const { data } = useQuery({
    queryKey: ['passkeys-config'],
    queryFn: () => api.get<{ origin: string | null }>('/auth/passkeys/config').then((r) => r.data),
    staleTime: Infinity,
    enabled: canAsk,
  });
  return canAsk() && data?.origin === window.location.origin;
}

/** Does this very device have a fingerprint reader, a face camera or a screen lock to use? */
export function useHasScreenLock(enabled: boolean): boolean {
  const { data } = useQuery({
    queryKey: ['screen-lock'],
    queryFn: () => window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(),
    staleTime: Infinity,
    networkMode: 'always',
    enabled,
  });
  return data === true;
}
