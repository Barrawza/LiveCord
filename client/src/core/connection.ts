import type { ConnectionStatus } from "./state";
import type { ClientEvent, ServerEvent } from "./types";

export interface SocketHandlers {
  onEvent(ev: ServerEvent): void;
  onStatus(status: ConnectionStatus): void;
}

export function backoffMs(attempt: number): number {
  return Math.min(1000 * 2 ** attempt, 15000);
}

/** WebSocket wrapper that reconnects with exponential backoff until close() is called. */
export class ChatSocket {
  private ws: WebSocket | null = null;
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closedByUser = false;
  private everOpened = false;

  constructor(
    private readonly url: string,
    private readonly handlers: SocketHandlers,
    private readonly WS: typeof WebSocket = WebSocket,
  ) {}

  connect(): void {
    this.closedByUser = false;
    this.handlers.onStatus(this.everOpened ? "reconnecting" : "connecting");
    const ws = new this.WS(this.url);
    this.ws = ws;
    ws.onopen = () => {
      this.attempt = 0;
      this.everOpened = true;
      this.handlers.onStatus("open");
    };
    ws.onmessage = (e: MessageEvent) => {
      if (typeof e.data !== "string") return;
      try {
        this.handlers.onEvent(JSON.parse(e.data) as ServerEvent);
      } catch {
        /* ignore malformed frames */
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.closedByUser) return;
      this.handlers.onStatus("reconnecting");
      this.timer = setTimeout(() => this.connect(), backoffMs(this.attempt++));
    };
    ws.onerror = () => {
      /* onclose follows and handles the retry */
    };
  }

  send(ev: ClientEvent): boolean {
    if (this.ws && this.ws.readyState === 1) {
      this.ws.send(JSON.stringify(ev));
      return true;
    }
    return false;
  }

  close(): void {
    this.closedByUser = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const ws = this.ws;
    this.ws = null;
    ws?.close();
    this.handlers.onStatus("idle");
  }
}
