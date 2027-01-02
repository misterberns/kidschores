import { useCallback, useState } from 'react';
import { Check, X } from 'lucide-react';
import type { PendingChoreClaim } from '../../api/client';
import { useDecide, useNeedsYou } from '../../hooks/useFamily';
import { useOffline } from '../../offline/connection';
import { plural } from '../../utils/plural';
import { ConfettiBurst } from '../celebrations/Confetti';
import { IconTile, MovingRow, Section } from './parts';

function Answer({ what, testIds, onAnswer }: { what: string; testIds: [string, string]; onAnswer: (yes: boolean) => void }) {
  const offline = useOffline();
  return (
    <>
      <button className="kc-sq is-no" aria-label={`Not yet: ${what}`} title="Not yet" disabled={offline} data-testid={testIds[1]} onClick={() => onAnswer(false)}>
        <X size={22} aria-hidden="true" />
      </button>
      <button className="kc-sq is-yes" aria-label={`Approve: ${what}`} title="Approve" disabled={offline} data-testid={testIds[0]} onClick={() => onAnswer(true)}>
        <Check size={24} aria-hidden="true" />
      </button>
    </>
  );
}

/**
 * Everything waiting for a parent, answered where it stands. Used on Home and on the
 * Parent tab. Rewards cost points, so "Approve 2 chores" never includes them.
 */
export function NeedsYou({ wide = false, caughtUp }: { wide?: boolean; caughtUp: React.ReactNode }) {
  const { chores, rewards, total, isLoading } = useNeedsYou();
  const d = useDecide();
  const offline = useOffline();
  const [party, setParty] = useState(false);
  const endParty = useCallback(() => setParty(false), []);

  const answer = (claims: PendingChoreClaim[], yes: boolean) => {
    d.decideChores(claims, yes);
    if (yes) setParty(true);
  };

  return (
    <>
      <ConfettiBurst show={party} onComplete={endParty} />
      {total === 0 ? (
        !isLoading && caughtUp
      ) : (
        <>
          <Section title="Needs you" count={total}>
            {chores.length > 1 && !offline && (
              <button onClick={() => answer(chores, true)} data-testid="approve-all-btn" className={wide ? 'kc-btn' : 'kc-link'}>
                {wide && <Check size={20} aria-hidden="true" />}
                Approve {chores.length} chores
              </button>
            )}
          </Section>
          <ul className={wide ? 'kc-need' : 'card kc-card kc-list'} data-testid="needs-you">
            {chores.map((c) => (
              <MovingRow key={c.id} id={`need-${c.id}`} testId={`approval-chore-${c.chore_id}`}>
                <IconTile icon={d.choreOf(c)?.icon} />
                <div className="kc-tx">
                  <b>{d.choreName(c)}</b>
                  <small>
                    {d.kidName(c)}
                    {d.choreOf(c) && ` · +${plural(d.worth(c), 'point')}`}
                  </small>
                </div>
                <Answer
                  what={`${d.choreName(c)}, ${d.kidName(c)}`}
                  testIds={[`approve-chore-btn-${c.chore_id}`, `deny-chore-btn-${c.chore_id}`]}
                  onAnswer={(yes) => answer([c], yes)}
                />
              </MovingRow>
            ))}
            {rewards.map((c) => (
              <MovingRow key={c.id} id={`need-${c.id}`} testId={`approval-reward-${c.reward_id}`}>
                <IconTile icon={d.rewardOf(c)?.icon || 'gift'} />
                <div className="kc-tx">
                  <b>{d.rewardName(c)}</b>
                  <small>
                    {d.kidName(c)} wants this · {plural(c.points_spent ?? d.rewardOf(c)?.cost ?? 0, 'point')}
                  </small>
                </div>
                <Answer
                  what={`${d.rewardName(c)}, ${d.kidName(c)}`}
                  testIds={[`approve-reward-btn-${c.reward_id}`, `deny-reward-btn-${c.reward_id}`]}
                  onAnswer={(yes) => d.decideReward(c, yes)}
                />
              </MovingRow>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
