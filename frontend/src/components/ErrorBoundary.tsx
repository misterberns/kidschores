import { Component, type ReactNode } from 'react';
import { reportError } from '../utils/monitoring';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, error: null };

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    reportError(error, { componentStack: errorInfo.componentStack, source: 'ErrorBoundary' });
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center p-4">
          <div className="text-center max-w-md">
            <h1 className="text-2xl font-bold mb-2">Something went wrong</h1>
            {/* Raw error text stays in the console (componentDidCatch) — never user-facing (audit U11) */}
            <p className="text-text-secondary mb-4">
              An unexpected error occurred. Reloading the app usually fixes it — your data is safe.
            </p>
            <button
              onClick={() => window.location.reload()}
              className="px-4 py-2 bg-primary-500 text-text-inverse rounded-lg hover:bg-primary-600 transition focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-primary-500/40"
            >
              Reload App
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default ErrorBoundary;
