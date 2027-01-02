/**
 * The family's day, as the screen should show it: server data with waiting taps
 * (pending/pendingActions.ts) applied. Home, Chores, the bell and the Parent tab all
 * read through these hooks, so one tap changes every place at once.
 */
import { useQueries, useQuery } from '@tanstack/react-query';
import { approvalsApi, choresApi, kidsApi, rewardsApi } from '../api/client';
import type { Kid, PendingChoreClaim, PendingRewardClaim, TodaysChore } from '../api/client';
import { act, isDecided, shownPoints, shownStatus, usePendingState, type ShownStatus } from '../pending/pendingActions';
import { useAuth } from '../auth';
import { deviceKind } from '../utils/device';
import { isOffline } from '../offline/connection';
import { plural } from '../utils/plural';

const POLL_MS = 30000;

export type TodayRow = Omit<TodaysChore, 'status'> & { status: ShownStatus };

/** Nothing to show: the last try failed, or there is no connection and nothing was saved. */
const isStuck = (q: { data: unknown; isError: boolean; fetchStatus: string }) =>
  q.data === undefined && (q.isError || q.fetchStatus === 'paused');

/** Everyone this session may see. A kid session only ever gets its own kid: the server
 *  refuses the others, and a stale cached list must not ask for them. */
export function useKids() {
  const { role, kidId } = useAuth();
  const pending = usePendingState();
  const query = useQuery({ queryKey: ['kids'], queryFn: () => kidsApi.list().then((r) => r.data) });
  const kids = (query.data ?? [])
    .filter((k) => role !== 'kid' || !kidId || k.id === kidId)
    .map((k): Kid => ({ ...k, points: shownPoints(pending, k.id, k.points) }));
  return { kids, data: query.data, isLoading: query.isLoading, isError: isStuck(query), refetch: query.refetch };
}

/** Today's chores for each kid, in the order of `kids`. */
export function useTodayFor(kids: Kid[]) {
  const pending = usePendingState();
  const results = useQueries({
    queries: kids.map((k) => ({
      queryKey: ['chores', 'today', k.id],
      queryFn: () => choresApi.todayForKid(k.id).then((r) => r.data),
      refetchInterval: POLL_MS,
    })),
  });
  return kids.map((kid, i) => {
    const rows = (results[i].data ?? []).map(
      (c): TodayRow => ({ ...c, status: shownStatus(pending, c.id, kid.id, c.status) })
    );
    return {
      kid,
      rows,
      done: rows.filter((c) => c.status !== 'pending').length,
      total: rows.length,
      isLoading: results[i].isLoading,
      isError: isStuck(results[i]),
    };
  });
}

export type Today = ReturnType<typeof useTodayFor>[number];

/** What a parent still has to answer. Parents only: the server refuses kid sessions. */
export function useNeedsYou() {
  const pending = usePendingState();
  const { data } = useQuery({
    queryKey: ['approvals'],
    queryFn: () => approvalsApi.pending().then((r) => r.data),
    refetchInterval: POLL_MS,
  });
  const chores = (data?.chores ?? []).filter((c) => !isDecided(pending, 'chore', c.chore_id, c.kid_id));
  const rewards = (data?.rewards ?? []).filter((c) => !isDecided(pending, 'reward', c.reward_id, c.kid_id));
  return { chores, rewards, total: chores.length + rewards.length, isLoading: !data };
}

/** The answers themselves: approve, "Not yet", and approve every chore. */
export function useDecide() {
  const { kids } = useKids();
  const { data: chores = [] } = useQuery({ queryKey: ['chores'], queryFn: () => choresApi.list().then((r) => r.data) });
  const { data: rewards = [] } = useQuery({ queryKey: ['rewards'], queryFn: () => rewardsApi.list().then((r) => r.data) });

  const kidOf = (id: string) => kids.find((k) => k.id === id);
  const choreOf = (c: PendingChoreClaim) => chores.find((x) => x.id === c.chore_id);
  const rewardOf = (c: PendingRewardClaim) => rewards.find((x) => x.id === c.reward_id);
  const kidName = (c: { kid_id: string; kid_name?: string | null }) => c.kid_name || kidOf(c.kid_id)?.name || 'A kid';
  const choreName = (c: PendingChoreClaim) => c.chore_name || choreOf(c)?.name || 'A chore';
  const rewardName = (c: PendingRewardClaim) => c.reward_name || rewardOf(c)?.name || 'A reward';
  /** What approving pays, worked out the way the server does it. */
  const worth = (c: PendingChoreClaim) =>
    Math.round((choreOf(c)?.default_points ?? 0) * (kidOf(c.kid_id)?.points_multiplier ?? 1));

  const decideChores = (claims: PendingChoreClaim[], approve: boolean) => {
    const points: Record<string, number> = {};
    if (approve) {
      for (const c of claims) points[c.kid_id] = (points[c.kid_id] ?? kidOf(c.kid_id)?.points ?? 0) + worth(c);
    }
    const message = !approve
      ? `${choreName(claims[0])} is back on the list`
      : claims.length > 1
        ? `${claims.length} chores approved`
        : `+${plural(worth(claims[0]), 'point')} for ${kidName(claims[0])}`;
    act(
      claims.map((c) => ({ type: 'decide', kind: 'chore', id: c.chore_id, kid_id: c.kid_id, approve })),
      message,
      claims.map(choreName),
      points
    );
  };

  const decideReward = (claim: PendingRewardClaim, approve: boolean) => {
    const kid = kidOf(claim.kid_id);
    act(
      [{ type: 'decide', kind: 'reward', id: claim.reward_id, kid_id: claim.kid_id, approve }],
      approve ? `${rewardName(claim)} approved` : `${rewardName(claim)}: not yet`,
      [rewardName(claim)],
      approve && kid ? { [kid.id]: Math.max(0, kid.points - (claim.points_spent ?? 0)) } : {}
    );
  };

  return { kidName, choreName, rewardName, worth, choreOf, rewardOf, decideChores, decideReward };
}

/** "I did it". */
export function claimChore(chore: { id: string; name: string }, kidId: string) {
  navigator.vibrate?.(12);
  act([{ type: 'claim', choreId: chore.id, kidId }], isOffline() ? `${chore.name}: saved on this ${deviceKind()}` : `${chore.name}: sent to a parent`, [chore.name]);
}
