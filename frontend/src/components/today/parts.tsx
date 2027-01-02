/** The small pieces Home, Chores and Rewards are built from (v1.0.0). */
import { useEffect, useRef, type ReactNode } from 'react';
import { motion } from 'framer-motion';
import { Check, Clock, CloudUpload, Target, Volume2 } from 'lucide-react';
import type { Kid } from '../../api/client';
import type { Today, TodayRow } from '../../hooks/useFamily';
import { claimChore } from '../../hooks/useFamily';
import { useTheme } from '../../theme';
import { deviceKind } from '../../utils/device';
import { plural } from '../../utils/plural';
import { DynamicIcon } from '../DynamicIcon';
import { pickTopGoal, useGoals } from '../goals/GoalRing';

export function useKidClass() {
  const { getKidColor } = useTheme();
  return (kid: { id: string; name: string }) => getKidColor(kid.id, kid.name).className;
}

const pct = (done: number, total: number) => (total ? Math.min(100, (100 * done) / total) : 0);

/** A kid's initial inside a ring that fills as the day gets done. */
export function KidRing({ name, done, total }: { name: string; done: number; total: number }) {
  return (
    <span className="kc-ring" style={{ '--p': pct(done, total) } as React.CSSProperties} aria-hidden="true">
      <i>{name.charAt(0).toUpperCase()}</i>
    </span>
  );
}

export function BigRing({ done, total }: { done: number; total: number }) {
  return (
    <span className="kc-ring kc-ring-big" style={{ '--p': pct(done, total) } as React.CSSProperties}>
      <i>
        <span>
          {done}/{total}
          <small>done</small>
        </span>
      </i>
    </span>
  );
}

export function Bar({ value, label }: { value: number; label: string }) {
  const v = Math.round(Math.max(0, Math.min(100, value)));
  return (
    <span className="kc-bar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={v}>
      <u style={{ width: `${v}%` }} />
    </span>
  );
}

export function IconTile({ icon, size = 26 }: { icon?: string; size?: number }) {
  return (
    <span className="kc-em" aria-hidden="true">
      <DynamicIcon icon={icon || 'star'} size={size} />
    </span>
  );
}

export function Section({ title, count, children }: { title: string; count?: number; children?: ReactNode }) {
  return (
    <div className="kc-sec">
      <h2>
        {title} {count !== undefined && <span>{count}</span>}
      </h2>
      {children}
    </div>
  );
}

const canSpeak = typeof window !== 'undefined' && 'speechSynthesis' in window;

/** Reads the chore out loud with the device's own voice; nothing leaves the device. */
export function SpeakButton({ text, name, className = '' }: { text: string; name: string; className?: string }) {
  if (!canSpeak) return null;
  return (
    <button
      className={`kc-icb ${className}`}
      aria-label={`Read it aloud: ${name}`}
      onClick={() => {
        const words = new SpeechSynthesisUtterance(text);
        words.lang = 'en-US';
        speechSynthesis.cancel();
        speechSynthesis.speak(words);
      }}
    >
      <Volume2 size={23} aria-hidden="true" />
    </button>
  );
}

const CIRCLE = {
  pending: { label: 'I did it', look: '', Icon: Check },
  unsent: { label: 'Waiting to send', look: 'is-wait', Icon: CloudUpload },
  claimed: { label: 'Waiting for a parent', look: 'is-wait', Icon: Clock },
  approved: { label: 'Done', look: 'is-ok', Icon: Check },
} as const;

/** The circle: tap it when the chore is done. */
export function DoneCircle({ chore, kidId, size = 22 }: { chore: TodayRow; kidId: string; size?: number }) {
  const { label, look, Icon } = CIRCLE[chore.status];
  return (
    <button
      data-testid={chore.status === 'pending' ? `claim-btn-${chore.id}` : undefined}
      className={`kc-tap ${look}`}
      disabled={chore.status !== 'pending'}
      aria-label={`${label}: ${chore.name}`}
      onClick={() => claimChore(chore, kidId)}
    >
      <Icon size={size} aria-hidden="true" />
    </button>
  );
}

/** A row that glides to its new place when it changes group. */
export function MovingRow({ id, children, testId }: { id: string; children: ReactNode; testId?: string }) {
  return (
    <motion.li layout="position" layoutId={id} transition={{ duration: 0.25 }} className="kc-li" data-testid={testId}>
      {children}
    </motion.li>
  );
}

export function ChoreRow({
  chore,
  kid,
  detail,
  compact = false,
}: {
  chore: TodayRow;
  kid: Kid;
  /** After the points: the room, for example. */
  detail?: string;
  compact?: boolean;
}) {
  const worth = Math.round(chore.default_points * (kid.points_multiplier || 1));
  return (
    <MovingRow id={`${kid.id}-${chore.id}`} testId={`chore-card-${chore.id}`}>
      <IconTile icon={chore.icon} size={compact ? 22 : 26} />
      <div className="kc-tx">
        <b data-testid={`chore-name-${chore.id}`}>{chore.name}</b>
        <small>
          {chore.status === 'claimed' && 'Waiting · '}
          {chore.status === 'unsent' && (compact ? 'Saved · ' : `Saved on this ${deviceKind()} · `)}
          <span data-testid={`chore-points-${chore.id}`}>{compact ? `+${worth}` : `+${plural(worth, 'point')}`}</span>
          {detail && chore.status !== 'unsent' && ` · ${detail}`}
        </small>
        {!compact && chore.description && <small className="kc-note">{chore.description}</small>}
      </div>
      <DoneCircle chore={chore} kidId={kid.id} />
    </MovingRow>
  );
}

const ORDER = { pending: 0, unsent: 1, claimed: 2, approved: 3 };
export const byStatus = (a: TodayRow, b: TodayRow) => ORDER[a.status] - ORDER[b.status];

export function dayText({ done, total, isError }: Pick<Today, 'done' | 'total' | 'isError'>): string {
  if (isError) return "Couldn't load today's chores";
  if (total === 0) return 'Nothing to do today';
  return done === total ? 'All done today' : `${done} of ${total} done today`;
}

/** The goal a kid is closest to, as one line (a parent's Home) or its own card (a kid's). */
export function GoalBar({ kid, line = false }: { kid: Kid; line?: boolean }) {
  const { data } = useGoals(kid.id);
  const goal = pickTopGoal(data);
  if (!goal) return null;
  const left = goal.target_points - kid.points;
  const bar = <Bar value={pct(kid.points, goal.target_points)} label={`Saved for ${goal.name}`} />;
  if (line) {
    return (
      <div className="kc-goal" data-testid={`goal-ring-${kid.id}`}>
        <Target size={17} aria-hidden="true" />
        <span className="kc-goal-name">{goal.name}</span>
        {bar}
        <span>{left > 0 ? `${left.toLocaleString('en-US')} to go` : 'Goal reached'}</span>
      </div>
    );
  }
  return (
    <>
      <Section title="Saving for" />
      <div className="card kc-card kc-saving" data-testid={`goal-ring-${kid.id}`}>
        <div>
          <b>{goal.name}</b>
          <span>
            {left > 0 ? `${kid.points.toLocaleString('en-US')} of ${goal.target_points.toLocaleString('en-US')}` : 'Goal reached'}
          </span>
        </div>
        {bar}
      </div>
    </>
  );
}

/** Pick a kid: a row of names with their rings. */
export function KidChips({ days, selected, onSelect }: { days: Today[]; selected: string; onSelect: (id: string) => void }) {
  const kidClass = useKidClass();
  if (days.length < 2) return null;
  return (
    <div className="kc-chips" role="group" aria-label="Select kid">
      {days.map(({ kid, done, total }) => (
        <button
          key={kid.id}
          className={`kc-chip ${kidClass(kid)}`}
          aria-pressed={kid.id === selected}
          onClick={() => onSelect(kid.id)}
        >
          <KidRing name={kid.name} done={done} total={total} />
          {kid.name}
        </button>
      ))}
    </div>
  );
}

/** A question that slides up from the bottom. Escape and a tap outside close it. */
export function Sheet({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal?.();
    return () => dialog?.close?.();
  }, []);
  return (
    <dialog
      ref={ref}
      className="kc-sheet"
      aria-label={label}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div>{children}</div>
    </dialog>
  );
}
