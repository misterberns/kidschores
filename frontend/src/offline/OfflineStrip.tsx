import { useLocation } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { CloudOff, TriangleAlert } from 'lucide-react';
import { useAuth } from '../auth';
import { countUnsent, dismissNotSent, usePendingState } from '../pending/pendingActions';
import { plural } from '../utils/plural';
import { useOffline } from './connection';
import { savedAt } from './savedAt';

function useOfflineText(): string {
  const client = useQueryClient();
  const { role } = useAuth();
  const { pathname } = useLocation();
  const unsent = countUnsent(usePendingState());
  if (unsent > 0) return `${plural(unsent, 'chore')} will send when you're back.`;
  const at = client.getQueryState(['kids'])?.dataUpdatedAt;
  const saved = at ? `Showing what was saved ${savedAt(at)}. ` : '';
  if (!['/', '/chores', '/rewards'].includes(pathname)) return '';
  if (pathname === '/rewards') return `${saved}You can get rewards again once you're back online.`;
  if (pathname === '/chores' || role === 'kid') return `${saved}You can still mark chores done.`;
  return `${saved}You can approve again once you're back online.`;
}

function Offline() {
  const text = useOfflineText();
  return (
    <div className="kc-strip" data-testid="offline-strip">
      <CloudOff size={20} aria-hidden="true" />
      <span>
        <b>You're offline.</b> {text}
      </span>
    </div>
  );
}

/** No connection, and chores that could not be sent. At the top of every page. */
export function OfflineStrip() {
  const offline = useOffline();
  const { notSent } = usePendingState();
  return (
    <div role="status">
      {offline && <Offline />}
      {notSent.map((n) => (
        <div key={n.tapId} className="kc-strip" data-testid="not-sent">
          <TriangleAlert size={20} aria-hidden="true" />
          <span>
            <b>Not sent: {n.name}.</b> {n.why} Ask a parent to add the points.
          </span>
          <button aria-label={`OK, hide: ${n.name}`} onClick={() => dismissNotSent(n.tapId)}>
            OK
          </button>
        </div>
      ))}
    </div>
  );
}
