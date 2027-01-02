import { ViewTransition, type ReactNode } from 'react';
import { useReducedMotion } from '../../hooks/useReducedMotion';

/**
 * A kid's ring keeps its identity between pages: on browsers with view transitions it
 * flies from Home to the kid's page and back. Elsewhere, or with reduced motion, it
 * is simply there.
 */
export function KidPhoto({ id, children }: { id: string; children: ReactNode }) {
  const still = useReducedMotion();
  return (
    <ViewTransition name={`kid-${id}`} default="none" share={still ? 'none' : 'auto'}>
      {children}
    </ViewTransition>
  );
}

/** One page replacing another: a short fade with a small lift. */
export function PageTransition({ page, children }: { page: string; children: ReactNode }) {
  const still = useReducedMotion();
  return (
    <ViewTransition key={page} default="none" enter={still ? 'none' : 'kc-page'} exit={still ? 'none' : 'kc-page'}>
      <div>{children}</div>
    </ViewTransition>
  );
}
