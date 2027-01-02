import { useSyncExternalStore } from 'react';

function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const mq = window.matchMedia(query);
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    },
    () => window.matchMedia(query).matches
  );
}

/** Tablet and computer: a side rail and columns. Phones: tabs at the bottom. */
export const useIsWide = () => useMediaQuery('(min-width: 768px)');
