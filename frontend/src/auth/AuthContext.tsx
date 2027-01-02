import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { api } from '../api/client';
import { onReconnect } from '../offline/connection';
import { forgetSavedPages, readSession, saveSession } from '../offline/savedPages';
import { clearIconNumber } from '../live/iconNumber';
import { flushPending, setPendingUser } from '../pending/pendingActions';

// Types
interface User {
  id: string;
  email: string;
  display_name: string;
  avatar_url?: string;
  oauth_provider?: string;
  is_active: boolean;
  created_at: string;
}

interface ParentProfile {
  id: string;
  name: string;
  has_pin: boolean;
  associated_kids: string[];
}

interface Kid {
  id: string;
  name: string;
  points: number;
  color?: string | null;
  picture_mode?: boolean;
}

interface AuthState {
  user: User | null;
  parent: ParentProfile | null;
  kids: Kid[];
  activeKidId: string | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  role: 'parent' | 'kid';
  kidId: string | null;  // kid_id from JWT for kid sessions
}

interface AuthContextType extends AuthState {
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string, displayName: string) => Promise<void>;
  applyTokens: (accessToken: string, refreshToken: string) => Promise<void>;
  loginWithGoogle: (code: string) => Promise<void>;
  logout: () => void;
  loginWithPasskey: () => Promise<void>;
  refreshToken: () => Promise<boolean>;
  setActiveKid: (kidId: string | null) => void;
  verifyPin: (pin: string) => Promise<boolean>;
}

const AuthContext = createContext<AuthContextType | null>(null);

// Token storage helpers
const TOKEN_KEY = 'kc_access_token';
const REFRESH_TOKEN_KEY = 'kc_refresh_token';
const ACTIVE_KID_KEY = 'kc_active_kid';

function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

function getStoredRefreshToken(): string | null {
  return localStorage.getItem(REFRESH_TOKEN_KEY);
}

function storeTokens(accessToken: string, refreshToken: string) {
  localStorage.setItem(TOKEN_KEY, accessToken);
  localStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
}

const SIGNED_OUT: AuthState = {
  user: null,
  parent: null,
  kids: [],
  activeKidId: null,
  isLoading: false,
  isAuthenticated: false,
  role: 'parent',
  kidId: null,
};

/** What GET /auth/me answers. */
interface Me {
  user: User;
  parent: ParentProfile | null;
  kids: Kid[];
  role?: 'parent' | 'kid';
  kid_id?: string | null;
}

function signedIn({ user, parent, kids, role, kid_id }: Me): AuthState {
  return {
    user,
    parent,
    kids,
    activeKidId: role === 'kid' ? kid_id ?? null : localStorage.getItem(ACTIVE_KID_KEY),
    isLoading: false,
    isAuthenticated: true,
    role: role || 'parent',
    kidId: kid_id || null,
  };
}

/** The server said no, as opposed to not being there. (While the server restarts, the
 *  proxy in front of it may answer with a 404 or 502 of its own.) */
function isRefusal(error: unknown): boolean {
  const status = (error as { response?: { status?: number } })?.response?.status;
  return status === 401 || status === 403;
}

/** Whose session is on this device right now. An answer that took long must not bring
 *  back somebody who has signed out, or land in the next person's session. */
function sessionOwner(): string | null {
  const token = getStoredToken();
  if (!token) return null;
  try {
    return JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).sub;
  } catch {
    return token;
  }
}

/** One refresh at a time, however many requests found out together that it is needed. */
let refreshing: Promise<boolean> | null = null;

function clearTokens() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(REFRESH_TOKEN_KEY);
  localStorage.removeItem(ACTIVE_KID_KEY);
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<AuthState>({
    user: null,
    parent: null,
    kids: [],
    activeKidId: localStorage.getItem(ACTIVE_KID_KEY),
    isLoading: true,
    isAuthenticated: false,
    role: 'parent',
    kidId: null,
  });

  // Set up axios interceptor for auth header
  useEffect(() => {
    const requestInterceptor = api.interceptors.request.use((config) => {
      const token = getStoredToken();
      if (token) {
        config.headers.Authorization = `Bearer ${token}`;
      }
      return config;
    });

    const responseInterceptor = api.interceptors.response.use(
      (response) => response,
      async (error) => {
        const originalRequest = error.config;
        const url: string = originalRequest?.url || '';

        // Retry on 401 by refreshing — but NEVER for the auth endpoints themselves.
        // A 401 from /auth/refresh (expired refresh token) must NOT trigger another
        // refresh, or the interceptor recurses indefinitely instead of logging out.
        const isAuthEndpoint = url.includes('/auth/refresh') || url.includes('/auth/login');
        if (
          error.response?.status === 401 &&
          !originalRequest._retry &&
          !isAuthEndpoint
        ) {
          originalRequest._retry = true;

          const refreshed = await refreshToken();
          if (refreshed) {
            // Retry original request with new token
            const token = getStoredToken();
            originalRequest.headers.Authorization = `Bearer ${token}`;
            return api(originalRequest);
          }
        }

        return Promise.reject(error);
      }
    );

    return () => {
      api.interceptors.request.eject(requestInterceptor);
      api.interceptors.response.eject(responseInterceptor);
    };
  }, []);

  const enter = useCallback((me: Me) => {
    saveSession(me);
    setPendingUser(me.user.id);
    setState(signedIn(me));
  }, []);

  /** The session is over: what the pages showed is deleted from the device. */
  const leave = useCallback(() => {
    clearTokens();
    forgetSavedPages();
    clearIconNumber();
    setPendingUser(null);
    setState(SIGNED_OUT);
  }, []);

  const refreshToken = useCallback((): Promise<boolean> => {
    const refresh = async () => {
      const refreshTokenValue = getStoredRefreshToken();
      if (!refreshTokenValue) return false;
      const owner = sessionOwner();

      try {
        const response = await api.post('/auth/refresh', { refresh_token: refreshTokenValue }, { quiet: true });
        if (sessionOwner() !== owner) return false;
        const { access_token, refresh_token } = response.data;
        storeTokens(access_token, refresh_token);
        // _retry: a refusal here is final. Refreshing again would wait for itself.
        const me = (await api.get('/auth/me', { _retry: true })).data;
        if (sessionOwner() !== owner) return false;
        enter(me);
        return true;
      } catch (error) {
        if (sessionOwner() !== owner) return false;
        // Another tab renewed it first, which used up this one.
        if (isRefusal(error) && getStoredRefreshToken() !== refreshTokenValue) return true;
        if (isRefusal(error)) leave();
        return false;
      }
    };
    refreshing ??= refresh().finally(() => {
      refreshing = null;
    });
    return refreshing;
  }, [enter, leave]);

  const checkAuth = useCallback(async () => {
    if (!getStoredToken()) {
      setState((prev) => ({ ...prev, isLoading: false }));
      return;
    }

    const owner = sessionOwner();
    try {
      const me = (await api.get('/auth/me')).data;
      if (sessionOwner() === owner) enter(me);
    } catch (error) {
      if (getStoredToken() && sessionOwner() !== owner) return;
      // Token invalid or expired: the interceptor has tried to refresh it, unless
      // there was nothing to refresh it with.
      if (isRefusal(error)) {
        if (!getStoredToken() || (!(await refreshToken()) && !getStoredRefreshToken())) leave();
        if (!getStoredToken()) return;
      }
      // No answer. That is no reason to sign anybody out: carry on with what is saved.
      const saved = readSession<Me>();
      if (saved) {
        setPendingUser(saved.user.id);
        setState(signedIn(saved));
      } else {
        setState((prev) => ({ ...prev, isLoading: false }));
      }
    }
  }, [enter, leave, refreshToken]);

  // Back online: is this still a valid session, and has anything changed about it?
  useEffect(() => onReconnect(() => void checkAuth()), [checkAuth]);

  // Check auth on mount
  useEffect(() => {
    checkAuth();
  }, [checkAuth]);

  const login = async (email: string, password: string) => {
    const response = await api.post('/auth/login', { email, password });
    const { access_token, refresh_token } = response.data;
    storeTokens(access_token, refresh_token);
    await checkAuth();
  };

  const register = async (email: string, password: string, displayName: string) => {
    const response = await api.post('/auth/register', {
      email,
      password,
      display_name: displayName,
    });
    const { access_token, refresh_token } = response.data;
    storeTokens(access_token, refresh_token);
    await checkAuth();
  };

  // Establish a session directly from tokens (e.g. after accepting an invitation,
  // where the backend returns access/refresh tokens rather than email+password).
  const applyTokens = useCallback(async (accessToken: string, refreshToken: string) => {
    storeTokens(accessToken, refreshToken);
    await checkAuth();
  }, [checkAuth]);

  const loginWithGoogle = useCallback(async (code: string) => {
    const response = await api.post('/auth/google', { code });
    const { access_token, refresh_token } = response.data;
    storeTokens(access_token, refresh_token);
    await checkAuth();
  }, [checkAuth]);

  const loginWithPasskey = useCallback(async () => {
    const { signInWithPasskey } = await import('./passkeys');
    const { access_token, refresh_token } = await signInWithPasskey();
    storeTokens(access_token, refresh_token);
    await checkAuth();
  }, [checkAuth]);

  const logout = () => {
    flushPending(true);
    // Best-effort server-side revocation of THIS device's refresh token
    // (v0.15.0 — /auth/logout denylists its jti). Fire-and-forget: local
    // logout must never block on the network.
    const refreshTokenValue = getStoredRefreshToken();
    if (refreshTokenValue) {
      api.post('/auth/logout', { refresh_token: refreshTokenValue }, { quiet: true }).catch(() => {
        /* offline / already-invalid — local logout proceeds regardless */
      });
    }
    leave();
  };

  const setActiveKid = (kidId: string | null) => {
    if (kidId) {
      localStorage.setItem(ACTIVE_KID_KEY, kidId);
    } else {
      localStorage.removeItem(ACTIVE_KID_KEY);
    }
    setState((prev) => ({ ...prev, activeKidId: kidId }));
  };

  const verifyPin = async (pin: string): Promise<boolean> => {
    if (!state.parent) return false;

    try {
      await api.post('/auth/verify-pin', {
        parent_id: state.parent.id,
        pin,
      });
      return true;
    } catch {
      return false;
    }
  };

  return (
    <AuthContext.Provider
      value={{
        ...state,
        login,
        register,
        applyTokens,
        loginWithGoogle,
        loginWithPasskey,
        logout,
        refreshToken,
        setActiveKid,
        verifyPin,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}

// Export types for use elsewhere
export type { User, ParentProfile, Kid, AuthContextType };
