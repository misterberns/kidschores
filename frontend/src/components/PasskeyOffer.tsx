import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Fingerprint } from 'lucide-react';
import { NEVER_KEY, OFFER_KEY } from '../auth/passkeyOffer';
import { useHasScreenLock, usePasskeysWorkHere } from '../auth/usePasskeys';

/** "Skip the password next time?", on Home, until it is answered once. */
export function PasskeyOffer() {
  const navigate = useNavigate();
  const [offered, setOffered] = useState(() => sessionStorage.getItem(OFFER_KEY) === '1');
  const worksHere = usePasskeysWorkHere();
  const hasLock = useHasScreenLock(offered && worksHere);
  if (!offered || !worksHere || !hasLock) return null;

  const answer = (yes: boolean) => {
    sessionStorage.removeItem(OFFER_KEY);
    if (!yes) localStorage.setItem(NEVER_KEY, '1');
    setOffered(false);
    if (yes) navigate('/passkeys');
  };

  return (
    <div className="card mb-4 p-4" data-testid="passkey-offer" role="region" aria-label="Skip the password">
      <div className="flex items-start gap-3">
        <Fingerprint size={26} className="text-primary-500 shrink-0" aria-hidden="true" />
        <div>
          <p className="font-bold text-text-primary">Skip the password next time?</p>
          <p className="text-sm text-text-secondary">Sign in on this device with your fingerprint or face.</p>
        </div>
      </div>
      <div className="flex gap-2 mt-3">
        <button className="kc-btn" onClick={() => answer(true)}>Set it up</button>
        <button className="kc-btn is-quiet" onClick={() => answer(false)}>Not now</button>
      </div>
    </div>
  );
}
