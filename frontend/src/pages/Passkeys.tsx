import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fingerprint, Laptop, Smartphone, Tablet, Trash2 } from 'lucide-react';
import { api } from '../api/client';
import { goToGoogle } from '../auth/google';
import { passkeyMessage } from '../auth/passkeyMessage';
import { addPasskey, type PasskeyDevice, type PasskeyList } from '../auth/passkeys';
import { usePasskeysWorkHere } from '../auth/usePasskeys';
import { useToast } from '../hooks/useToast';
import { deviceKind } from '../utils/device';

/** The server stores UTC without saying so. */
const parse = (iso: string) => new Date(/Z|[+-]\d\d:\d\d$/.test(iso) ? iso : `${iso}Z`);

function day(iso: string): string {
  const d = parse(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return 'today';
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(d.getFullYear() !== now.getFullYear() && { year: 'numeric' }),
  });
}

function DeviceIcon({ name }: { name: string }) {
  const Icon = /phone/i.test(name) ? Smartphone : /ipad|tablet/i.test(name) ? Tablet : Laptop;
  return <Icon size={22} aria-hidden="true" />;
}

function Device({ device }: { device: PasskeyDevice }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [sure, setSure] = useState(false);
  const remove = useMutation({
    mutationFn: () => api.delete(`/auth/passkeys/${device.id}`),
    onSuccess: () => {
      toast.success(`${device.name} removed`);
      return queryClient.invalidateQueries({ queryKey: ['passkeys'] });
    },
    meta: { errorFallback: "Couldn't remove this device" },
  });
  return (
    <li className="kc-li" data-testid="passkey-device">
      <span className="kc-em"><DeviceIcon name={device.name} /></span>
      <div className="kc-tx">
        <b>{device.name}</b>
        <small>
          Added {day(device.created_at)} · {device.last_used ? `Last used ${day(device.last_used)}` : 'Not used yet'}
        </small>
      </div>
      {sure ? (
        <button className="kc-btn is-quiet" disabled={remove.isPending} onBlur={() => setSure(false)} onClick={() => remove.mutate()} autoFocus>
          Remove?
        </button>
      ) : (
        <button className="kc-icb" aria-label={`Remove ${device.name}`} onClick={() => setSure(true)}>
          <Trash2 size={20} aria-hidden="true" />
        </button>
      )}
    </li>
  );
}

const WHY = `so nobody else can add theirs while your ${deviceKind()} is open.`;

function AddDevice({ list }: { list: PasskeyList }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [secret, setSecret] = useState('');
  const { needs, google_recent } = list;
  const google = needs !== 'password' && !google_recent;
  const typed = needs === 'password' ? 'password' : needs === 'google_pin' ? 'PIN' : null;
  const add = useMutation({
    mutationFn: () => addPasskey(secret),
    onSuccess: () => {
      setSecret('');
      toast.success('This device is set up');
      return queryClient.invalidateQueries({ queryKey: ['passkeys'] });
    },
    meta: { suppressErrorToast: true },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (google) goToGoogle('/passkeys');
    else add.mutate();
  };

  return (
    <form className="card p-4 mt-4" onSubmit={submit}>
      <h2 className="font-bold text-lg mb-1">Add this device</h2>
      <p className="text-sm text-text-secondary mb-3" id="passkey-why">
        {google
          ? `Sign in with Google again first, ${WHY}`
          : typed
            ? `Enter your ${typed} first, ${WHY}`
            : 'You just signed in with Google, so you can go ahead.'}
      </p>
      {!google && typed && (
        <input
          type="password"
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
          required
          aria-label={typed === 'PIN' ? 'Your PIN' : 'Your password'}
          aria-describedby="passkey-why"
          autoComplete={typed === 'PIN' ? 'off' : 'current-password'}
          inputMode={typed === 'PIN' ? 'numeric' : undefined}
          className="w-full px-4 py-3 rounded-lg border border-[var(--border-color)] bg-bg-base text-text-primary mb-3"
        />
      )}
      {add.isError && (
        <p role="alert" className="text-sm text-status-overdue-text mb-3">{passkeyMessage(add.error)}</p>
      )}
      <button className="kc-btn is-wide" disabled={add.isPending}>
        {!google && <Fingerprint size={20} aria-hidden="true" />}
        {google ? 'Continue with Google' : 'Continue'}
      </button>
    </form>
  );
}

export function Passkeys() {
  const worksHere = usePasskeysWorkHere();
  const { data, isError } = useQuery({
    queryKey: ['passkeys'],
    queryFn: () => api.get<PasskeyList>('/auth/passkeys').then((r) => r.data),
  });

  return (
    <div className="container mx-auto px-4 py-6 max-w-2xl">
      <div className="flex items-center gap-3 mb-6">
        <Fingerprint size={32} className="text-primary-500 shrink-0" aria-hidden="true" />
        <h1 className="text-xl font-bold">Fingerprint or face sign{'\u2011'}in</h1>
      </div>
      <div className="card p-4">
        <p className="text-text-secondary">
          Sign in without typing your password. Your fingerprint or face stays on your device and is never sent to
          KidsChores.
        </p>
        {isError && <p role="alert" className="mt-3 text-status-overdue-text">Couldn't load your devices.</p>}
        {!!data?.passkeys.length && (
          <ul className="kc-list mt-2 -mx-3 -mb-2">
            {data.passkeys.map((d) => <Device key={d.id} device={d} />)}
          </ul>
        )}
      </div>
      {data && worksHere && <AddDevice list={data} />}
      {data && !worksHere && (
        <p className="mt-4 text-text-secondary">A device can't be added from this address or browser.</p>
      )}
    </div>
  );
}
