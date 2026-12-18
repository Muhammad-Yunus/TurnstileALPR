import type { Server as HttpServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import type { WsEvent } from '../../shared/types.ts';

const MAX_WS_BUFFERED_BYTES = 2 * 1024 * 1024;

export class WsTelemetryBroadcaster {
  private wss: WebSocketServer | null = null;
  private subscriptions = new Map<WebSocket, number | null>();
  private aliveMap = new Map<WebSocket, boolean>();
  private heartbeatTimer: NodeJS.Timeout | null = null;

  public attach(httpServer: HttpServer): void {
    this.wss = new WebSocketServer({ server: httpServer, path: '/ws' });

    this.wss.on('connection', (ws) => {
      this.subscriptions.set(ws, null);
      this.aliveMap.set(ws, true);

      ws.on('pong', () => {
        this.aliveMap.set(ws, true);
      });

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString()) as { type?: string; gateId?: number | null };
          if (msg.type === 'subscribe') {
            this.subscriptions.set(ws, typeof msg.gateId === 'number' ? msg.gateId : null);
          }
        } catch {
          // Ignore malformed client message
        }
      });

      ws.on('close', () => {
        this.subscriptions.delete(ws);
        this.aliveMap.delete(ws);
      });
    });

    if (!this.heartbeatTimer) {
      this.heartbeatTimer = setInterval(() => {
        for (const ws of Array.from(this.subscriptions.keys())) {
          if (this.aliveMap.get(ws) === false) {
            this.subscriptions.delete(ws);
            this.aliveMap.delete(ws);
            ws.terminate();
            continue;
          }
          this.aliveMap.set(ws, false);
          if (ws.readyState === WebSocket.OPEN) {
            ws.ping();
          }
        }
      }, 30_000);
      this.heartbeatTimer.unref();
    }
  }

  public shutdown(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.wss?.close();
    this.subscriptions.clear();
    this.aliveMap.clear();
  }

  public broadcast(event: WsEvent): void {
    if (!this.wss) return;
    const serialized = JSON.stringify(event);
    const payload = event.payload as unknown as Record<string, unknown>;
    const targetGateId =
      typeof payload.gateId === 'number'
        ? payload.gateId
        : typeof payload.id === 'number' && event.type === 'gate:updated'
          ? payload.id
          : undefined;

    for (const [client, filterGateId] of this.subscriptions.entries()) {
      if (client.readyState !== WebSocket.OPEN) continue;
      if (client.bufferedAmount > MAX_WS_BUFFERED_BYTES) continue;
      if (filterGateId !== null && targetGateId !== undefined && filterGateId !== targetGateId) {
        continue;
      }
      client.send(serialized);
    }
  }
}

export const wsBroadcaster = new WsTelemetryBroadcaster();
