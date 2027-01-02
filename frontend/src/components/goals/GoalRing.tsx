import { useQuery } from '@tanstack/react-query';
import { goalsApi } from '../../api/client';
import type { GoalsListResponse, SavingsGoal } from '../../api/client';

/** Shared per-kid goals query — react-query dedupes by key, so the Home card
 * (ring + real points_per_dollar for the $ line + celebration watcher) and the
 * Allowance goals card all ride ONE fetch. */
export function useGoals(kidId: string | null | undefined) {
  return useQuery({
    queryKey: ['goals', kidId],
    queryFn: () => goalsApi.list(kidId!).then(res => res.data),
    enabled: !!kidId,
  });
}

/** Nearest-complete active goal (highest progress, tiebreak oldest) — the
 * closest payoff is the most motivating thing to show in the compact slot. */
export function pickTopGoal(data: GoalsListResponse | undefined): SavingsGoal | null {
  const active = (data?.goals ?? []).filter(g => g.status === 'active');
  if (active.length === 0) return null;
  return [...active].sort(
    (a, b) =>
      b.progress_pct - a.progress_pct ||
      new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
  )[0];
}

export function formatGoalDollars(points: number, pointsPerDollar: number): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(
    points / (pointsPerDollar || 100)
  );
}
