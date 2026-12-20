import { Component, type ErrorInfo, type ReactNode } from "react";
import { failures } from "./copy";

type Props = { message: string; children: ReactNode };
type State = { status: "ok" } | { status: "failed" };

/**
 * Keeps one screen's failed lookup inside the shell, with the screen's own sentence and Try again, which mounts the screen anew
 * and so asks the server again. A Convex query that fails throws while rendering, so a boundary is the only place to catch it.
 */
export class ScreenBoundary extends Component<Props, State> {
  state: State = { status: "ok" };
  static getDerivedStateFromError(): State { return { status: "failed" }; }
  componentDidCatch(error: unknown, info: ErrorInfo) {
    // Name and first component only: the message of a failed request can carry an address.
    console.error("A Venom Media screen could not load.", error instanceof Error ? error.name : typeof error, info.componentStack?.split("\n")[1]?.trim());
  }
  render() {
    if (this.state.status === "ok") return this.props.children;
    return (
      <div className="empty">
        <p role="alert">{this.props.message}</p>
        <button type="button" className="btn" onClick={() => this.setState({ status: "ok" })}>{failures.tryAgain}</button>
      </div>
    );
  }
}
