/**
 * The frame around every page (v1.0.0): tabs at the bottom on a phone, a side rail on
 * a tablet or computer, and one account menu for everything that is not a daily task.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  Bell, ChartNoAxesColumn, CircleHelp, ClipboardList, Fingerprint, Gift, House, LogOut, Monitor, Moon, Sun, Users, Wallet,
} from 'lucide-react';
import { useAuth } from '../../auth';
import { usePasskeysWorkHere } from '../../auth/usePasskeys';
import { OfflineStrip } from '../../offline/OfflineStrip';
import { useIsWide } from '../../hooks/useMediaQuery';
import { useTheme, type ThemeMode } from '../../theme';
import { Logo } from '../Logo';
import { VersionChip } from '../VersionChip';
import { ReportProblemButton } from '../feedback/ReportProblemButton';
import { NotificationBell } from '../notifications/NotificationBell';

const TABS = [
  { path: '/', Icon: House, label: 'Home', testId: 'nav-home' },
  { path: '/chores', Icon: ClipboardList, label: 'Chores', testId: 'nav-chores' },
  { path: '/rewards', Icon: Gift, label: 'Rewards', testId: 'nav-rewards' },
  { path: '/allowance', Icon: Wallet, label: 'Money', testId: 'nav-allowance' },
  { path: '/admin', Icon: Users, label: 'Parent', testId: 'nav-admin' },
];

function useTabs() {
  const { role } = useAuth();
  const { pathname } = useLocation();
  // A kid's page is opened from Home, so Home stays lit.
  const current = pathname.startsWith('/kids/') ? '/' : pathname;
  return TABS.filter((t) => role !== 'kid' || t.path !== '/admin').map((t) => ({ ...t, active: t.path === current }));
}

/** Who is using the app: the kid picked on "Who's using KidsChores?", or the signed-in person. */
function useWho() {
  const { user, kids, activeKidId } = useAuth();
  return kids.find((k) => k.id === activeKidId)?.name || user?.display_name || 'Parent';
}

const THEMES: { value: ThemeMode; label: string; Icon: typeof Sun }[] = [
  { value: 'light', label: 'Light', Icon: Sun },
  { value: 'dark', label: 'Dark', Icon: Moon },
  { value: 'system', label: 'Auto', Icon: Monitor },
];

function AccountMenu({ wide = false }: { wide?: boolean }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const { user, role, kidId, logout } = useAuth();
  const { mode, setMode } = useTheme();
  const passkeys = usePasskeysWorkHere();
  const who = useWho();
  const close = () => setOpen(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    const onPointer = (e: PointerEvent) => {
      const t = e.target as Element;
      // "Report a problem" opens its own window, outside this box.
      if (!box.current?.contains(t) && !t.closest('[role="dialog"]')) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [open]);

  return (
    <div className="kc-account" ref={box}>
      <button
        ref={button}
        data-testid="account-button"
        className={wide ? 'kc-rail-item' : 'kc-icb kc-me'}
        aria-label={wide ? undefined : 'Account menu'}
        aria-expanded={open}
        aria-controls="account-menu"
        onClick={() => setOpen((o) => !o)}
      >
        {wide ? (
          <>
            <span className="kc-me-small" aria-hidden="true">{who.charAt(0).toUpperCase()}</span>
            <span className="truncate">{who}</span>
          </>
        ) : (
          who.charAt(0).toUpperCase()
        )}
      </button>
      {open && (
        <div id="account-menu" data-testid="account-menu" className={`card kc-menu ${wide ? 'is-up' : ''}`}>
          <p className="kc-menu-who">
            <b>{who}</b>
            {role === 'parent' && <small>{user?.email}</small>}
          </p>
          {role === 'kid' ? (
            <Link to={`/kids/${kidId}`} onClick={close}>
              <ChartNoAxesColumn size={20} aria-hidden="true" /> My history and badges
            </Link>
          ) : (
            <Link to="/select-kid" onClick={close}>
              <Users size={20} aria-hidden="true" /> Who's using KidsChores?
            </Link>
          )}
          <Link to="/notifications" onClick={close}>
            <Bell size={20} aria-hidden="true" /> Notification settings
          </Link>
          {passkeys && (
            <Link to="/passkeys" onClick={close}>
              <Fingerprint size={20} aria-hidden="true" /> Fingerprint or face sign-in
            </Link>
          )}
          <Link to="/help" onClick={close}>
            <CircleHelp size={20} aria-hidden="true" /> Help
          </Link>
          <div className="kc-seg" role="group" aria-label="Appearance">
            {THEMES.map(({ value, label, Icon }) => (
              <button key={value} data-testid={`theme-mode-${value}`} aria-pressed={mode === value} onClick={() => setMode(value)}>
                <Icon size={16} aria-hidden="true" /> {label}
              </button>
            ))}
          </div>
          <button onClick={logout}>
            <LogOut size={20} aria-hidden="true" /> Sign out
          </button>
          <div className="kc-menu-foot">
            <ReportProblemButton />
            <VersionChip />
          </div>
        </div>
      )}
    </div>
  );
}

/** On a phone the page header holds the account button and the bell; the rail has both otherwise. */
export function AccountButton() {
  return useIsWide() ? null : <AccountMenu />;
}

export function HeaderBell() {
  const { role } = useAuth();
  return useIsWide() ? null : <NotificationBell role={role === 'kid' ? 'kid' : 'parent'} />;
}

export function PageHeader({ title, over, start, children }: { title: string; over?: string; start?: ReactNode; children?: ReactNode }) {
  return (
    <header className="kc-hd">
      {start}
      <div className="kc-hd-title">
        {over && <small>{over}</small>}
        <h1>{title}</h1>
      </div>
      {children}
    </header>
  );
}

/** Money, Parent, Help and the settings have their own headings, so a phone only needs the bar. */
export function PlainHeader() {
  const wide = useIsWide();
  if (wide) return null;
  return (
    <header className="kc-hd kc-hd-plain">
      <AccountButton />
      <span className="kc-hd-title">
        <Logo variant="horizontal" size={160} />
      </span>
      <HeaderBell />
    </header>
  );
}

function SideRail() {
  const { role } = useAuth();
  const tabs = useTabs();
  return (
    <div className="kc-rail">
      <div className="kc-rail-top">
        <Logo variant="wordmark" size={130} />
        <NotificationBell role={role === 'kid' ? 'kid' : 'parent'} align="left" />
      </div>
      <nav aria-label="Main">
        {tabs.map(({ path, Icon, label, testId, active }) => (
          <Link key={path} to={path} data-testid={testId} className="kc-rail-item" aria-current={active ? 'page' : undefined}>
            <Icon size={21} aria-hidden="true" /> {label}
          </Link>
        ))}
      </nav>
      <div className="kc-rail-end">
        <Link to="/help" className="kc-rail-item">
          <CircleHelp size={21} aria-hidden="true" /> Help
        </Link>
        <AccountMenu wide />
      </div>
    </div>
  );
}

function BottomTabs() {
  const tabs = useTabs();
  return (
    <nav className="kc-tabs" aria-label="Main">
      {tabs.map(({ path, Icon, label, testId, active }) => (
        <Link key={path} to={path} data-testid={testId} aria-current={active ? 'page' : undefined}>
          <span><Icon size={23} aria-hidden="true" /></span>
          {label}
        </Link>
      ))}
    </nav>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const wide = useIsWide();
  return (
    <div className={`kc-app ${wide ? 'is-wide' : ''}`}>
      {wide && <SideRail />}
      <main className="kc-main">
        <OfflineStrip />
        {children}
      </main>
      {!wide && <BottomTabs />}
    </div>
  );
}
