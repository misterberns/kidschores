import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { goalsApi, rewardsApi } from '../api/client';
import type { Kid, Reward } from '../api/client';
import { useAuth } from '../auth';
import { ConfettiBurst } from '../components/celebrations/Confetti';
import { DynamicIcon } from '../components/DynamicIcon';
import { useGoals } from '../components/goals/GoalRing';
import { PageHeader } from '../components/shell/Shell';
import { SkeletonChoreCardList } from '../components/skeletons';
import { Bar, KidChips, Sheet, useKidClass } from '../components/today/parts';
import { useKids, useTodayFor } from '../hooks/useFamily';
import { useToast } from '../hooks/useToast';
import { useOffline } from '../offline/connection';
import { plural } from '../utils/plural';

/** "Get Pizza night?", then what happened. */
function GetSheet({ reward, kid, onClose, onGot }: { reward: Reward; kid: Kid; onClose: () => void; onGot: () => void }) {
  const queryClient = useQueryClient();
  // Fixed when the question is asked: the balance behind it may already have moved on.
  const [left] = useState(kid.points - reward.cost);
  const ask = useMutation({
    mutationFn: () => rewardsApi.redeem(reward.id, kid.id),
    onSuccess: () => {
      for (const key of ['kids', 'approvals', 'approvals-count', 'goals']) queryClient.invalidateQueries({ queryKey: [key] });
      if (!reward.requires_approval) onGot();
    },
    meta: { errorFallback: "Couldn't ask for this reward" },
  });

  return (
    <Sheet label={`Get ${reward.name}?`} onClose={onClose}>
      <DynamicIcon icon={reward.icon || 'gift'} size={64} />
      {ask.isSuccess ? (
        <>
          <h2>{reward.requires_approval ? 'Sent to a parent' : "It's yours"}</h2>
          <p>
            {reward.requires_approval
              ? 'The points come off when they say yes.'
              : `${plural(reward.cost, 'point')} spent. ${kid.name} has ${left.toLocaleString('en-US')} left.`}
          </p>
          <button className="kc-btn is-wide" onClick={onClose}>OK</button>
        </>
      ) : (
        <>
          <h2>Get {reward.name}?</h2>
          <p>
            It costs {plural(reward.cost, 'point')}. {kid.name} will have {left.toLocaleString('en-US')} left.
          </p>
          <button className="kc-btn is-wide" disabled={ask.isPending} onClick={() => ask.mutate()}>
            {ask.isPending ? 'Sending…' : reward.requires_approval ? 'Ask a parent' : 'Get it now'}
          </button>
          <button className="kc-btn is-quiet is-wide" onClick={onClose}>Not now</button>
        </>
      )}
    </Sheet>
  );
}

function RewardCard({ reward, kid, onGet }: { reward: Reward; kid: Kid; onGet: () => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const offline = useOffline();
  const { data: goals } = useGoals(kid.id);
  const missing = reward.cost - kid.points;
  const saving = goals?.goals.some((g) => g.status === 'active' && g.name === reward.name && g.target_points === reward.cost);
  const save = useMutation({
    mutationFn: () => goalsApi.create(kid.id, { name: reward.name, icon: reward.icon, target_points: reward.cost }),
    onSuccess: () => {
      toast.success(`${kid.name} is saving for ${reward.name}`);
      return queryClient.invalidateQueries({ queryKey: ['goals', kid.id] });
    },
    meta: { errorFallback: "Couldn't start saving for this" },
  });

  return (
    <li className="card kc-card kc-rw" data-testid={`reward-card-${reward.id}`}>
      <span className="kc-art" aria-hidden="true"><DynamicIcon icon={reward.icon || 'gift'} size={46} /></span>
      <b data-testid={`reward-name-${reward.id}`}>{reward.name}</b>
      {reward.description && <small>{reward.description}</small>}
      <small data-testid={`reward-cost-${reward.id}`}>{plural(reward.cost, 'point')}</small>
      {missing <= 0 ? (
        <button className="kc-btn" data-testid={`redeem-btn-${reward.id}`} aria-label={`Get it: ${reward.name}`} disabled={offline} onClick={onGet}>
          Get it
        </button>
      ) : (
        <>
          <Bar value={(100 * kid.points) / reward.cost} label={`Saved for ${reward.name}`} />
          <button
            className="kc-btn is-quiet"
            data-testid={`save-btn-${reward.id}`}
            disabled={saving || save.isPending || offline}
            aria-label={saving ? `Saving for ${reward.name}` : `${plural(missing, 'point')} to go. Save for ${reward.name}`}
            onClick={() => save.mutate()}
          >
            {saving ? (
              <><Check size={18} aria-hidden="true" /> Saving for it</>
            ) : (
              `${missing.toLocaleString('en-US')} to go · Save`
            )}
          </button>
        </>
      )}
    </li>
  );
}

export function Rewards() {
  const queryClient = useQueryClient();
  const kidClass = useKidClass();
  const { role, activeKidId } = useAuth();
  const { kids } = useKids();
  const days = useTodayFor(kids);
  const [picked, setPicked] = useState<string | null>(activeKidId);
  const [asking, setAsking] = useState<Reward | null>(null);
  const [party, setParty] = useState(false);
  const { data: list, isLoading, isError, fetchStatus } = useQuery({
    queryKey: ['rewards'],
    queryFn: () => rewardsApi.list().then((r) => r.data),
  });

  const data = list ?? [];
  const stuck = !list && (isError || fetchStatus === 'paused');

  const kid = kids.find((k) => k.id === picked) ?? kids[0];
  // What this kid can have now comes first, then the closest ones to save for.
  const rewards = kid
    ? data
        .filter((r) => !r.eligible_kids?.length || r.eligible_kids.includes(kid.id))
        .sort((a, b) => Number(a.cost > kid.points) - Number(b.cost > kid.points) || a.cost - b.cost)
    : [];

  return (
    <div className={kid ? kidClass(kid) : ''}>
      <ConfettiBurst show={party} onComplete={() => setParty(false)} />
      <PageHeader title="Rewards">{kid && <span className="kc-pts" data-testid="shop-points">{plural(kid.points, 'point')}</span>}</PageHeader>
      {kid && <KidChips days={days} selected={kid.id} onSelect={setPicked} />}
      {isLoading ? (
        <div className="mt-4"><SkeletonChoreCardList count={3} /></div>
      ) : stuck ? (
        <p className="kc-empty" role="alert">
          Couldn't load the reward shop. Check your connection and{' '}
          <button className="underline" onClick={() => queryClient.invalidateQueries({ queryKey: ['rewards'] })}>try again</button>.
        </p>
      ) : rewards.length === 0 ? (
        <p className="kc-empty">
          Reward shop is empty!
          {role !== 'kid' && <><br />Parents can add rewards from the Parent section.</>}
        </p>
      ) : (
        <ul className="kc-shop">
          {rewards.map((r) => (
            <RewardCard key={r.id} reward={r} kid={kid} onGet={() => setAsking(r)} />
          ))}
        </ul>
      )}
      {asking && kid && (
        <GetSheet
          key={asking.id}
          reward={asking}
          kid={kid}
          onClose={() => setAsking(null)}
          onGot={() => {
            setAsking(null);
            setParty(true);
          }}
        />
      )}
    </div>
  );
}
