import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { SlidersHorizontal, Trophy } from 'lucide-react';
import { categoriesApi, challengesApi, choresApi } from '../api/client';
import type { Chore, Kid } from '../api/client';
import { useAuth } from '../auth';
import { CategoryFilter } from '../components/CategoryBadge';
import { DynamicIcon } from '../components/DynamicIcon';
import { SkeletonChoreCardList } from '../components/skeletons';
import { PageHeader } from '../components/shell/Shell';
import { Bar, ChoreRow, DoneCircle, IconTile, KidChips, Section, SpeakButton, byStatus, useKidClass } from '../components/today/parts';
import { useKids, useTodayFor, type TodayRow } from '../hooks/useFamily';
import { plural } from '../utils/plural';

const GROUPS = [
  ['To do', 'pending'],
  ['Waiting to send', 'unsent'],
  ['Waiting for a parent', 'claimed'],
  ['Done', 'approved'],
] as const;

const REPEATS: Record<string, string> = { daily: 'Daily', weekly: 'Weekly', biweekly: 'Every 2 weeks', monthly: 'Monthly' };

/** Big pictures and read-aloud, for a kid who doesn't read yet (a switch per kid in Parent > Kids). */
function Tiles({ rows, kid }: { rows: TodayRow[]; kid: Kid }) {
  return (
    <ul className="kc-tiles" data-testid="picture-tiles">
      {[...rows].sort(byStatus).map((c) => (
        <motion.li key={c.id} layout="position" transition={{ duration: 0.25 }} className="card kc-card kc-tile" data-testid={`chore-card-${c.id}`}>
          <SpeakButton className="kc-say" name={c.name} text={[c.name, c.description].filter(Boolean).join('. ')} />
          <span aria-hidden="true"><DynamicIcon icon={c.icon} size={62} /></span>
          <b data-testid={`chore-name-${c.id}`}>{c.name}</b>
          <DoneCircle chore={c} kidId={kid.id} size={28} />
        </motion.li>
      ))}
    </ul>
  );
}

function Challenges({ kidId }: { kidId: string }) {
  const { data = [] } = useQuery({
    queryKey: ['challenges', 'active'],
    queryFn: () => challengesApi.list(true).then((r) => r.data),
  });
  const mine = data.flatMap((ch) => ch.progress.filter((p) => p.kid_id === kidId).map((p) => ({ ch, p })));
  if (!mine.length) return null;
  return (
    <ul className="card kc-card kc-list mt-4">
      {mine.map(({ ch, p }) => (
        <li key={ch.id} className="kc-li">
          <IconTile icon={ch.icon || 'target'} />
          <div className="kc-tx">
            <b>{ch.name}</b>
            <Bar value={p.completed ? 100 : (100 * p.progress) / Math.max(p.target, 1)} label={ch.name} />
          </div>
          <small>
            {p.completed ? (
              <span className="inline-flex items-center gap-1 text-status-approved-text font-semibold">
                <Trophy size={14} aria-hidden="true" /> Done
              </span>
            ) : (
              `${p.progress} of ${p.target}`
            )}
          </small>
        </li>
      ))}
    </ul>
  );
}

/** Every chore there is, whoever it belongs to. Nothing to tap here: "done" is a fact about a day. */
function AllChores({ chores, kids }: { chores: Chore[]; kids: Kid[] }) {
  const names = (c: Chore) => c.assigned_kids.map((id) => kids.find((k) => k.id === id)?.name).filter(Boolean).join(', ');
  return (
    <ul className="card kc-card kc-list mt-4">
      {chores.map((c) => (
        <li key={c.id} className="kc-li" data-testid={`chore-card-${c.id}`}>
          <IconTile icon={c.icon} />
          <div className="kc-tx">
            <b data-testid={`chore-name-${c.id}`}>{c.name}</b>
            <small data-testid={`chore-assigned-${c.id}`}>{names(c) || 'No kids yet'}</small>
          </div>
          <small className="text-right">
            <span data-testid={`chore-points-${c.id}`}>{plural(c.default_points, 'point')}</span>
            <br />
            {REPEATS[c.recurring_frequency] ?? 'Once'}
          </small>
        </li>
      ))}
    </ul>
  );
}

export function Chores() {
  const queryClient = useQueryClient();
  const kidClass = useKidClass();
  const { role, activeKidId } = useAuth();
  const { kids, isLoading: loadingKids, isError: kidsError } = useKids();
  const days = useTodayFor(kids);
  const [all, setAll] = useState(false);
  const [picked, setPicked] = useState<string | null>(activeKidId);
  const [filtering, setFiltering] = useState(false);
  const [room, setRoom] = useState<string | null>(null);

  const { data: categories = [] } = useQuery({
    queryKey: ['categories'],
    queryFn: () => categoriesApi.list().then((r) => r.data),
  });
  const everything = useQuery({ queryKey: ['chores'], queryFn: () => choresApi.list().then((r) => r.data), enabled: all });

  const day = days.find((d) => d.kid.id === picked) ?? days[0];
  const roomName = (id?: string) => categories.find((c) => c.id === id)?.name;
  const inRoom = <T extends { category_id?: string }>(list: T[]) => (room ? list.filter((c) => c.category_id === room) : list);

  const rows = inRoom(day?.rows ?? []);
  const allRows = inRoom(everything.data ?? []);
  const isLoading = loadingKids || (all ? everything.isLoading : day?.isLoading);
  const isError = all
    ? !everything.data && (everything.isError || everything.fetchStatus === 'paused')
    : kidsError || day?.isError;
  const isEmpty = all ? allRows.length === 0 : rows.length === 0;
  const tiles = !all && !!day?.kid.picture_mode;

  return (
    <div className={day ? kidClass(day.kid) : ''}>
      <PageHeader title="Chores">
        <div className="kc-seg" role="group" aria-label="Which chores">
          <button aria-pressed={!all} onClick={() => setAll(false)}>Today</button>
          <button aria-pressed={all} onClick={() => setAll(true)}>All</button>
        </div>
        {categories.length > 0 && (
          <button
            className={`kc-icb ${room ? 'is-on' : ''}`}
            aria-label={room ? `Filter by room: ${roomName(room)}` : 'Filter by room'}
            aria-expanded={filtering}
            onClick={() => setFiltering((f) => !f)}
          >
            <SlidersHorizontal size={23} aria-hidden="true" />
          </button>
        )}
      </PageHeader>

      {filtering && (
        <div className="kc-filter">
          <CategoryFilter categories={categories} selected={room} onSelect={setRoom} />
        </div>
      )}
      {!all && day && <KidChips days={days} selected={day.kid.id} onSelect={setPicked} />}
      {!all && day && day.total > 0 && (
        <div className="kc-progress">
          <Bar value={(100 * day.done) / day.total} label={`${day.kid.name}'s day`} />
          <b>{day.done} of {day.total}</b>
        </div>
      )}
      {!all && day && <Challenges kidId={day.kid.id} />}

      {isLoading ? (
        <div className="mt-4"><SkeletonChoreCardList count={4} /></div>
      ) : isError ? (
        <p className="kc-empty" role="alert">
          Couldn't load chores. Check your connection and{' '}
          <button className="underline" onClick={() => queryClient.invalidateQueries({ queryKey: ['chores'] })}>try again</button>.
        </p>
      ) : isEmpty ? (
        <p className="kc-empty">
          {room
            ? `No ${roomName(room)} chores here.`
            : !all
              ? 'No chores scheduled for today!'
              : role === 'kid'
                ? 'No chores yet.'
                : 'No chores yet. Parents can add chores from the Parent section.'}
        </p>
      ) : all ? (
        <AllChores chores={allRows} kids={kids} />
      ) : tiles ? (
        <Tiles rows={rows} kid={day.kid} />
      ) : (
        GROUPS.map(([title, status]) => {
          const group = rows.filter((c) => c.status === status);
          return group.length === 0 ? null : (
            <section key={status} data-testid={`group-${status}`}>
              <Section title={title} count={group.length} />
              <ul className="card kc-card kc-list">
                {group.map((c) => (
                  <ChoreRow key={c.id} chore={c} kid={day.kid} detail={roomName(c.category_id)} />
                ))}
              </ul>
            </section>
          );
        })
      )}
    </div>
  );
}
