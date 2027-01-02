import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Snowflake } from 'lucide-react';
import { useAuth } from '../auth';
import { BadgeDisplay } from '../components/gamification/BadgeDisplay';
import { LevelBadge } from '../components/gamification/LevelBadge';
import { formatGoalDollars, useGoals } from '../components/goals/GoalRing';
import { KidPhoto } from '../components/shell/transitions';
import { GoalBar, KidChips, KidRing, Section, dayText, useKidClass } from '../components/today/parts';
import { useKids, useTodayFor } from '../hooks/useFamily';
import { plural } from '../utils/plural';
import { History } from './History';

/** One kid: today, badges, and everything they have done. */
export function KidPage() {
  const { kidId } = useParams();
  const { role, activeKidId } = useAuth();
  const { kids, isLoading, data } = useKids();
  const navigate = useNavigate();
  const kidClass = useKidClass();
  const days = useTodayFor(kids);
  const day = days.find((d) => d.kid.id === kidId);
  const { data: goals } = useGoals(day?.kid.id);

  if (!day) {
    if (isLoading || !data) return null;
    const other = kids.find((k) => k.id === activeKidId) ?? kids[0];
    return <Navigate to={other ? `/kids/${other.id}` : '/'} replace />;
  }

  const { kid } = day;
  return (
    <div className={kidClass(kid)}>
      <header className="kc-hd">
        <Link to="/" className="kc-icb" aria-label="Back to Home">
          <ArrowLeft size={24} aria-hidden="true" />
        </Link>
        <KidPhoto id={kid.id}>
          <KidRing name={kid.name} done={day.done} total={day.total} />
        </KidPhoto>
        <div className="kc-hd-title">
          <h1>{kid.name}</h1>
          <small>{dayText(day)}</small>
        </div>
        <div className="text-right">
          <span className="kc-pts">{plural(kid.points, 'point')}</span>
          {goals && <small>{formatGoalDollars(kid.points, goals.points_per_dollar)}</small>}
        </div>
      </header>

      {role !== 'kid' && <KidChips days={days} selected={kid.id} onSelect={(id) => navigate(`/kids/${id}`, { replace: true })} />}
      <GoalBar kid={kid} />
      <Section title="Badges">
        <span className="ml-auto"><LevelBadge points={kid.points} size="sm" showProgress={false} /></span>
      </Section>
      <div className="card kc-card p-4 mb-5">
        {kid.badges?.length ? (
          <BadgeDisplay badges={kid.badges} size="sm" maxDisplay={12} />
        ) : (
          <p className="text-text-secondary">No badges yet. The first one comes with the first approved chore.</p>
        )}
      </div>
      {kid.streak_freeze_count > 0 && (
        <p className="flex items-center gap-2 mb-5 text-text-secondary">
          <Snowflake size={18} aria-hidden="true" />
          {plural(kid.streak_freeze_count, 'streak freeze')} saved for a missed day
        </p>
      )}
      <History key={kid.id} kid={kid} />
    </div>
  );
}
