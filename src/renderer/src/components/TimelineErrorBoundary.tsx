import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';

interface TimelineErrorBoundaryProps {
  children: ReactNode;
  /** Clearing happens when this value changes identity, so loading another job leaves the error behind. */
  resetKey: unknown;
}

interface TimelineErrorBoundaryState {
  message: string;
}

export const RENDER_ERROR_TITLE = '화면을 그리는 중 오류가 발생했습니다';

/**
 * Keeps one bad timeline.json from blanking the whole app: a render failure inside the viewer
 * becomes the same in-panel alert the loader uses, and the rest of Flucto keeps working.
 */
export class TimelineErrorBoundary extends Component<TimelineErrorBoundaryProps, TimelineErrorBoundaryState> {
  state: TimelineErrorBoundaryState = { message: '' };

  static getDerivedStateFromError(error: unknown): TimelineErrorBoundaryState {
    return { message: error instanceof Error ? error.message : String(error) };
  }

  componentDidUpdate(previous: TimelineErrorBoundaryProps): void {
    if (previous.resetKey !== this.props.resetKey && this.state.message) this.setState({ message: '' });
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Timeline viewer render failed:', error, info.componentStack);
  }

  render() {
    if (!this.state.message) return this.props.children;
    return (
      <p role="alert" className="flex gap-2 rounded-xl border border-red-400/30 bg-red-500/10 p-3 text-xs leading-5 text-red-200">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 break-words">
          {RENDER_ERROR_TITLE}
          <span className="mt-1 block text-red-300/80">{this.state.message}</span>
        </span>
      </p>
    );
  }
}
