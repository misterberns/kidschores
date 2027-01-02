import { getApiErrorMessage } from '../utils/errorMessage';

/** What to say when signing in with, or adding, a fingerprint or face did not work. */
export function passkeyMessage(error: unknown): string {
  const name = (error as { name?: string })?.name;
  // Browsers use this one name for "canceled", "timed out" and "nothing set up here".
  if (name === 'NotAllowedError' || name === 'AbortError') {
    return "That didn't go through. Try again, or use your password.";
  }
  if (name === 'InvalidStateError') return 'This device is already set up.';
  if (name === 'NotSupportedError' || name === 'SecurityError' || name === 'ConstraintError') {
    return "This device can't do that here. Use your password.";
  }
  return getApiErrorMessage(error, 'Something went wrong. Use your password.');
}
