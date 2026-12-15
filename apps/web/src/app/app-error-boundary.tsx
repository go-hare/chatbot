import { Component, type ErrorInfo, type ReactNode } from 'react';

export interface ErrorBoundaryProps {
  readonly children: ReactNode;
  readonly fallback?: (args: {
    readonly error: Error;
    readonly reset: () => void;
  }) => ReactNode;
  readonly onError?: (error: Error, info: ErrorInfo) => void;
  readonly resetKeys?: readonly unknown[];
}

interface ErrorBoundaryState {
  readonly error: Error | null;
}

const INITIAL_STATE: ErrorBoundaryState = { error: null };

export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  override state: ErrorBoundaryState = INITIAL_STATE;

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    this.props.onError?.(error, info);
    console.error('[ErrorBoundary]', error, info.componentStack);
  }

  override componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.error === null) {
      return;
    }
    const prev = prevProps.resetKeys;
    const next = this.props.resetKeys;
    if (!prev || !next) {
      return;
    }
    if (prev.length !== next.length) {
      this.reset();
      return;
    }
    for (let i = 0; i < prev.length; i++) {
      if (!Object.is(prev[i], next[i])) {
        this.reset();
        return;
      }
    }
  }

  readonly reset = (): void => {
    this.setState(INITIAL_STATE);
  };

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) {
      return this.props.children;
    }
    if (this.props.fallback) {
      return this.props.fallback({ error, reset: this.reset });
    }
    return (
      <div
        role="alert"
        className="flex h-full w-full items-center justify-center p-6 text-ink"
      >
        <div className="flex w-full max-w-[420px] flex-col items-center rounded-panel border border-line bg-surface p-6 text-center shadow-card">
          <h2 className="text-[16px] font-semibold text-ink">
            当前视图渲染出现异常
          </h2>
          <p className="mt-2 max-h-28 w-full overflow-auto rounded-md bg-surface-muted px-3 py-2 font-mono text-ui-xs break-words text-ink-secondary">
            {error.message || '未知渲染错误'}
          </p>
          <button
            type="button"
            onClick={this.reset}
            className="ui-btn-primary mt-4 inline-flex h-9 cursor-pointer items-center justify-center rounded-full px-5 text-ui-sm font-semibold"
          >
            重试渲染
          </button>
        </div>
      </div>
    );
  }
}

export function AppErrorBoundary({ children }: { readonly children: ReactNode }) {
  return (
    <ErrorBoundary
      fallback={({ error }) => (
        <div
          role="alert"
          className="ui-page-gradient flex h-screen w-screen items-center justify-center p-6 text-ink"
        >
          <div className="flex w-full max-w-[420px] flex-col items-center rounded-panel border border-line bg-surface p-7 text-center shadow-card">
            <h1 className="text-[18px] font-bold tracking-[-0.015em] text-ink">
              页面渲染出现异常
            </h1>
            <p className="mt-2 max-h-28 w-full overflow-auto rounded-md bg-surface-muted px-3 py-2 font-mono text-ui-xs break-words text-ink-secondary">
              {error.message || '未知渲染错误'}
            </p>
            <button
              type="button"
              onClick={() => {
                if (typeof window !== 'undefined') {
                  window.location.reload();
                }
              }}
              className="ui-btn-primary mt-5 inline-flex h-10 cursor-pointer items-center justify-center rounded-full px-6 text-ui-base font-semibold"
            >
              重新加载
            </button>
          </div>
        </div>
      )}
    >
      {children}
    </ErrorBoundary>
  );
}
