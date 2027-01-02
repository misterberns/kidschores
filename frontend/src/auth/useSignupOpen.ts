import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';

/** False only when this server says new accounts are by invitation only. */
export function useSignupOpen(): boolean {
  const { data } = useQuery({
    queryKey: ['signup-open'],
    queryFn: () => api.get<{ open: boolean }>('/auth/signup').then((r) => r.data),
    staleTime: Infinity,
  });
  return data?.open !== false;
}
