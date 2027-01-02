import { useEffect, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { AlertCircle, Check, Flame, Sparkle } from 'lucide-react';
import type { Kid, SavingsGoal } from '../api/client';
import { useAuth } from '../auth';
import { PageHeader, AccountButton, HeaderBell } from '../components/shell/Shell';
import { KidPhoto } from '../components/shell/transitions';
import { AnimatedPoints } from '../components/AnimatedPoints';
import { BadgeCelebration } from '../components/celebrations/BadgeCelebration';
import { GoalCelebration } from '../components/celebrations/GoalCelebration';
import { useGoals } from '../components/goals/GoalRing';
import { InstallAppBanner } from '../components/InstallAppBanner';
import { PasskeyOffer } from '../components/PasskeyOffer';
import { SkeletonKidCardList } from '../components/skeletons';
import { NeedsYou } from '../components/today/NeedsYou';
import { BigRing, ChoreRow, GoalBar, IconTile, KidRing, Section, SpeakButton, byStatus, dayText, useKidClass } from '../components/today/parts';
import { claimChore, useKids, useTodayFor, type Today } from '../hooks/useFamily';
import { useIsWide } from '../hooks/useMediaQuery';
import { plural } from '../utils/plural';

function today() {
  return new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
}

/** A kid at a glance. Tapping the top opens that kid's own page. */
function KidCard({ day, wide }: { day: Today; wide: boolean }) {
  const kidClass = useKidClass();
  const { kid, rows, done, total } = day;
  const top = (
    <span className="kc-kid-top">
      <KidPhoto id={kid.id}>
        <KidRing name={kid.name} done={done} total={total} />
      </KidPhoto>
      <span className="kc-kid-name">
        <b data-testid={`kid-name-${kid.id}`}>{kid.name}</b>
        <small>{day.isLoading ? 'Loading…' : wide && total > done ? `${done} of ${total} done` : dayText(day)}</small>
      </span>
      <span className="kc-kid-points">
        <span data-testid={`kid-points-${kid.id}`}>
          <AnimatedPoints value={kid.points} showIcon={false} />
        </span>
        <small>points</small>
      </span>
    </span>
  );

  if (!wide) {
    return (
      <Link to={`/kids/${kid.id}`} className={`card kc-card kc-kid ${kidClass(kid)}`} data-testid={`kid-card-${kid.id}`}>
        {top}
        <GoalBar kid={kid} line />
      </Link>
    );
  }
  return (
    <section className={`card kc-card kc-kid kc-col ${kidClass(kid)}`} data-testid={`kid-card-${kid.id}`} aria-label={kid.name}>
      <Link to={`/kids/${kid.id}`}>{top}</Link>
      <ul className="kc-list">
        {[...rows].sort(byStatus).map((c) => (
          <ChoreRow key={c.id} chore={c} kid={kid} compact />
        ))}
      </ul>
    </section>
  );
}

function ParentHome({ kids }: { kids: Kid[] }) {
  const wide = useIsWide();
  const days = useTodayFor(kids);
  return (
    <>
      <NeedsYou
        wide={wide}
        caughtUp={
          <div className="card kc-card kc-caught-up">
            <Check size={24} aria-hidden="true" />
            <b>You're all caught up</b>
          </div>
        }
      />
      {wide ? <h2 className="sr-only">Today</h2> : <Section title="Today" />}
      <div className={wide ? 'kc-cols' : 'kc-stack'}>
        {days.map((day) => (
          <KidCard key={day.kid.id} day={day} wide={wide} />
        ))}
      </div>
    </>
  );
}

function KidHome({ kid }: { kid: Kid }) {
  const kidClass = useKidClass();
  const [day] = useTodayFor([kid]);
  const { rows, done, total } = day;
  const next = rows.find((c) => c.status === 'pending');
  const left = total - done;
  const streak = kid.overall_chore_streak;
  const worth = next ? plural(Math.round(next.default_points * (kid.points_multiplier || 1)), 'point') : '';

  return (
    <div className={`kc-narrow ${kidClass(kid)}`} data-testid={`kid-card-${kid.id}`}>
      <Link to={`/kids/${kid.id}`} className="card kc-card kc-day" aria-label={`${dayText(day)}. Open my page`}>
        <KidPhoto id={kid.id}>
          <BigRing done={done} total={total} />
        </KidPhoto>
        <span>
          <b>
            {day.isLoading
              ? 'Loading…'
              : day.isError || total === 0
                ? dayText(day)
                : left === 0
                  ? 'All done. Nice work.'
                  : left === 1
                    ? 'One left today'
                    : `${left} left today`}
          </b>
          {streak > 0 && (
            <small>
              <Flame size={18} aria-hidden="true" /> {streak === 1 ? 'Day 1 of a streak' : `${streak} days in a row`}
            </small>
          )}
        </span>
      </Link>

      {next && (
        <>
          <Section title="Next up" />
          <div className="card kc-card kc-next" data-testid="next-up">
            <div>
              <IconTile icon={next.icon} size={40} />
              <span>
                <b>{next.name}</b>
                <small>+{worth}</small>
              </span>
              <SpeakButton name={next.name} text={[next.name, next.description, worth].filter(Boolean).join('. ')} />
            </div>
            <button className="kc-btn is-wide" onClick={() => claimChore(next, kid.id)}>
              <Check size={20} aria-hidden="true" /> I did it
            </button>
          </div>
        </>
      )}
      <GoalBar kid={kid} />
    </div>
  );
}

/** The kid's own device celebrates new badges and a reached goal, once each. */
function Celebrations({ kid }: { kid: Kid }) {
  const badgeKey = `kidschores-badges-seen-${kid.id}`;
  const earned = kid.badges || [];
  const [badges, setBadges] = useState<string[]>([]);
  useEffect(() => {
    const seen = parseInt(localStorage.getItem(badgeKey) || '0', 10);
    if (earned.length > seen) setBadges(earned.slice(seen));
    // badges can shrink if a custom badge is deleted: resync silently
    else if (earned.length < seen) localStorage.setItem(badgeKey, String(earned.length));
  }, [kid.id, earned.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // Once per goal and device; the balance can drop below the target again later.
  const { data: goals } = useGoals(kid.id);
  const [goal, setGoal] = useState<SavingsGoal | null>(null);
  const goalKey = (id: string) => `kidschores-goal-celebrated-${id}`;
  useEffect(() => {
    const reached = goals?.goals.find((g) => g.status === 'active' && g.reached && localStorage.getItem(goalKey(g.id)) !== '1');
    if (reached) setGoal(reached);
  }, [kid.id, goals]);

  return (
    <>
      <BadgeCelebration
        badgeIds={badges}
        kidName={kid.name}
        show={badges.length > 0}
        onClose={() => {
          localStorage.setItem(badgeKey, String(earned.length));
          setBadges([]);
        }}
      />
      <GoalCelebration
        goal={goal}
        kidId={kid.id}
        kidName={kid.name}
        pointsPerDollar={goals?.points_per_dollar ?? 100}
        show={goal !== null && badges.length === 0}
        onClose={() => {
          if (goal) localStorage.setItem(goalKey(goal.id), '1');
          setGoal(null);
        }}
      />
    </>
  );
}

export function Home() {
  const { kids, data, isLoading, isError, refetch } = useKids();
  const { role, user } = useAuth();
  const isKid = role === 'kid';
  const me = isKid ? kids[0] : undefined;

  if (data && kids.length === 0) {
    // Parents go to the setup wizard; kids see a simple message
    if (!isKid) return <Navigate to="/onboarding" replace />;
    return (
      <div className="text-center py-12">
        <Sparkle size={40} className="mx-auto mb-4 text-primary-500" aria-hidden="true" />
        <h1 className="text-2xl font-bold text-text-primary">No kids yet</h1>
        <p className="mt-2 text-text-secondary">Ask a parent to set things up.</p>
      </div>
    );
  }

  const name = (me?.name ?? user?.display_name ?? '').split(' ')[0];
  return (
    <>
      <PageHeader title={name ? `Hi, ${name}` : 'Hi'} over={today()} start={<AccountButton />}>
        {me ? (
          <span className="kc-pts" data-testid={`kid-points-${me.id}`}>
            {plural(me.points, 'point')}
          </span>
        ) : (
          !isKid && <HeaderBell />
        )}
      </PageHeader>
      <PasskeyOffer />
      <InstallAppBanner />
      {isLoading ? (
        <SkeletonKidCardList count={2} />
      ) : isError ? (
        <div className="card p-4 flex items-start gap-3 bg-status-overdue-bg border border-status-overdue-border" role="alert">
          <AlertCircle size={20} className="text-status-overdue-text flex-shrink-0 mt-0.5" aria-hidden="true" />
          <div className="text-status-overdue-text">
            <p className="font-bold">Couldn't load your family</p>
            <button className="underline min-h-11" onClick={() => refetch()}>
              Try again
            </button>
          </div>
        </div>
      ) : me ? (
        <>
          <Celebrations kid={me} />
          <KidHome kid={me} />
        </>
      ) : (
        <ParentHome kids={kids} />
      )}
    </>
  );
}
