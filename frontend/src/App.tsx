import { Fragment, Suspense, useEffect, useState, type ReactNode } from 'react';
import { BrowserRouter, Routes, Route, useLocation, Navigate } from 'react-router-dom';
import { QueryClientProvider, useQuery } from '@tanstack/react-query';
import { MotionConfig } from 'framer-motion';
import { lazyWithRetry } from './utils/lazyWithRetry';
import { createQueryClient } from './queryClient';
import { AuthProvider, useAuth, ProtectedRoute } from './auth';
import { ThemeProvider, useTheme } from './theme';
import { kidsApi } from './api/client';
import { getKioskToken } from './kiosk/kioskClient';
import { bindPendingActions } from './pending/pendingActions';
import { useOffline } from './offline/connection';
import { bindSavedPages } from './offline/savedPages';
import { LiveUpdates } from './live/LiveUpdates';
import { UndoBar } from './pending/UndoBar';
import { PlainHeader, Shell } from './components/shell/Shell';
import { PageTransition } from './components/shell/transitions';
import { ToastProvider } from './components/notifications/ToastProvider';
import ErrorBoundary from './components/ErrorBoundary';

// Route pages are code-split (v0.15.1): each loads on demand behind Suspense,
// via lazyWithRetry (reload-once on a stale post-deploy chunk hash, then the
// ErrorBoundary). Pages are imported NOWHERE else — keep it that way or the
// static import folds the page back into the entry chunk (contract-tested).
const Home = lazyWithRetry(() => import('./pages/Home').then(m => ({ default: m.Home })));
const Chores = lazyWithRetry(() => import('./pages/Chores').then(m => ({ default: m.Chores })));
const Rewards = lazyWithRetry(() => import('./pages/Rewards').then(m => ({ default: m.Rewards })));
const Admin = lazyWithRetry(() => import('./pages/Admin').then(m => ({ default: m.Admin })));
const Login = lazyWithRetry(() => import('./pages/Login').then(m => ({ default: m.Login })));
const Register = lazyWithRetry(() => import('./pages/Register').then(m => ({ default: m.Register })));
const ForgotPassword = lazyWithRetry(() => import('./pages/ForgotPassword').then(m => ({ default: m.ForgotPassword })));
const ResetPassword = lazyWithRetry(() => import('./pages/ResetPassword').then(m => ({ default: m.ResetPassword })));
const AcceptInvitation = lazyWithRetry(() => import('./pages/AcceptInvitation').then(m => ({ default: m.AcceptInvitation })));
const GoogleCallback = lazyWithRetry(() => import('./pages/GoogleCallback').then(m => ({ default: m.GoogleCallback })));
const SelectKid = lazyWithRetry(() => import('./pages/SelectKid').then(m => ({ default: m.SelectKid })));
const NotificationSettings = lazyWithRetry(() => import('./pages/NotificationSettings'));
const Passkeys = lazyWithRetry(() => import('./pages/Passkeys').then(m => ({ default: m.Passkeys })));
const Allowance = lazyWithRetry(() => import('./pages/Allowance').then(m => ({ default: m.Allowance })));
const KidPage = lazyWithRetry(() => import('./pages/KidPage').then(m => ({ default: m.KidPage })));
const Help = lazyWithRetry(() => import('./pages/Help'));
const Onboarding = lazyWithRetry(() => import('./pages/Onboarding').then(m => ({ default: m.Onboarding })));
const Kiosk = lazyWithRetry(() => import('./pages/Kiosk').then(m => ({ default: m.Kiosk })));

/** Full-screen spinner — the Suspense fallback while a page chunk loads
 *  (same visual as the auth-loading state). */
function PageSpinner() {
  return (
    <div className="min-h-[40vh] flex items-center justify-center">
      <div className="w-12 h-12 border-4 border-primary-500 border-t-transparent rounded-full animate-spin" />
    </div>
  );
}

const queryClient = createQueryClient();
bindPendingActions(queryClient);
bindSavedPages(queryClient);

/** These pages bring their own header; the rest get a plain bar on a phone. */
const OWN_HEADER = ['/', '/chores', '/rewards'];

/** These can be read from what was saved (offline/savedPages.ts). */
const WORKS_OFFLINE = ['/', '/chores', '/rewards', '/help'];

/** Opened without a connection, the other pages would only be empty. One that is already
 *  open stays as it is, with whatever was being typed. */
function NeedsConnection({ children }: { children: ReactNode }) {
  const offline = useOffline();
  const [openedOffline] = useState(offline);
  if (openedOffline && offline) {
    return <p className="kc-empty" data-testid="needs-connection">This page needs a connection. It opens as soon as you're back online.</p>;
  }
  return children;
}

function AppPages() {
  const location = useLocation();
  const { pathname } = location;
  const { role } = useAuth();
  // Going from one kid to another is the same page with other numbers.
  const page = pathname.startsWith('/kids/') ? '/kids' : pathname;
  const Page = WORKS_OFFLINE.includes(page) ? Fragment : NeedsConnection;

  return (
    <PageTransition page={page}>
      {!OWN_HEADER.includes(page) && page !== '/kids' && <PlainHeader />}
      {/* Inside the transition: a page that is still loading shows the spinner in place. */}
      <Suspense fallback={<PageSpinner />}>
        <Page key={page}>
        <Routes location={location}>
          <Route path="/" element={<Home />} />
          <Route path="/chores" element={<Chores />} />
          <Route path="/rewards" element={<Rewards />} />
          <Route path="/allowance" element={<Allowance />} />
          <Route path="/kids/:kidId" element={<KidPage />} />
          {/* Until v1.0.0 this was its own tab; old bookmarks land on a kid's page. */}
          <Route path="/history" element={<KidPage />} />
          {role === 'parent' && <Route path="/admin" element={<Admin />} />}
          {role === 'parent' && <Route path="/onboarding" element={<Onboarding />} />}
          <Route path="/notifications" element={<NotificationSettings />} />
          <Route path="/passkeys" element={<Passkeys />} />
          <Route path="/help" element={<Help />} />
        </Routes>
        </Page>
      </Suspense>
    </PageTransition>
  );
}

/** Hands the family's colors to the theme, for every signed-in page. */
function FamilyColors() {
  const { kids: mine } = useAuth();
  const { setFamilyColors } = useTheme();
  const { data } = useQuery({ queryKey: ['kids'], queryFn: () => kidsApi.list().then(res => res.data) });
  useEffect(() => setFamilyColors(data ?? mine), [data, mine, setFamilyColors]);
  return null;
}

// Auth-aware routing wrapper
function AppRoutes() {
  const { isAuthenticated, isLoading } = useAuth();
  const location = useLocation();

  // Show loading while checking auth
  if (isLoading) {
    return (
      <div className="min-h-[100dvh] flex items-center justify-center bg-bg-base">
        <div className="flex flex-col items-center gap-4">
          <div className="w-12 h-12 border-4 border-primary-500 border-t-transparent rounded-full animate-spin" />
          <p className="text-text-muted">Loading...</p>
        </div>
      </div>
    );
  }

  return (
    <Suspense
      fallback={
        <div className="min-h-[100dvh] flex items-center justify-center bg-bg-base">
          <div className="w-12 h-12 border-4 border-primary-500 border-t-transparent rounded-full animate-spin" />
        </div>
      }
    >
    <Routes location={location}>
      {/* Public routes */}
      <Route
        path="/login"
        element={isAuthenticated ? <Navigate to="/" replace /> : <Login />}
      />
      <Route
        path="/register"
        element={isAuthenticated ? <Navigate to="/" replace /> : <Register />}
      />
      <Route
        path="/forgot-password"
        element={isAuthenticated ? <Navigate to="/" replace /> : <ForgotPassword />}
      />
      <Route
        path="/reset-password"
        element={isAuthenticated ? <Navigate to="/" replace /> : <ResetPassword />}
      />
      <Route
        path="/accept-invitation"
        element={isAuthenticated ? <Navigate to="/" replace /> : <AcceptInvitation />}
      />
      <Route
        path="/auth/google/callback"
        element={<GoogleCallback />}
      />

      {/* Kiosk / shared tablet (v0.18.0): its own claim-only device token, never a
          user session, so it sits outside ProtectedRoute. */}
      <Route path="/kiosk" element={<Kiosk />} />

      {/* Kid selector (authenticated but before main app) */}
      <Route
        path="/select-kid"
        element={
          <ProtectedRoute>
            <FamilyColors />
            <SelectKid />
          </ProtectedRoute>
        }
      />

      {/* Protected routes - main app */}
      <Route
        path="/*"
        element={
          // A signed-out kiosk tablet that lands on any app path goes back to the board.
          !isAuthenticated && getKioskToken() ? <Navigate to="/kiosk" replace /> :
          <ProtectedRoute>
            <AppContent />
          </ProtectedRoute>
        }
      />
    </Routes>
    </Suspense>
  );
}

function AppContent() {
  return (
    <Shell>
      <FamilyColors />
      <LiveUpdates />
      <AppPages />
    </Shell>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <MotionConfig reducedMotion="user">
            <ToastProvider />
            <BrowserRouter>
              <AuthProvider>
                <AppRoutes />
                <UndoBar />
              </AuthProvider>
            </BrowserRouter>
          </MotionConfig>
        </ThemeProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}
