import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../auth';
import { useNeedsYou } from '../hooks/useFamily';
import { clearIconNumber, setIconNumber } from './iconNumber';
import { startLiveUpdates } from './stream';

/** Parents only: the server refuses this list to kids. */
function IconNumber() {
  const { total, isLoading } = useNeedsYou();
  useEffect(() => {
    if (!isLoading) setIconNumber(total);
  }, [total, isLoading]);
  return null;
}

/** Shows what others change within seconds, and keeps the number on the app icon. */
export function LiveUpdates() {
  const client = useQueryClient();
  const { role, refreshToken } = useAuth();

  useEffect(() => startLiveUpdates(() => void client.invalidateQueries(), refreshToken), [client, refreshToken]);
  useEffect(() => {
    if (role === 'kid') clearIconNumber();
  }, [role]);

  return role === 'parent' ? <IconNumber /> : null;
}
