import { randomUUID } from 'crypto';
import { SshConnector, type SshConnectorParams, type SshTarget } from './ssh-connector';
import { TerminalState } from './terminal-state';
import { TerminalOutputFlow } from './terminal-output-flow';
import type { ServerMessage } from '../../shared/terminal-protocol';

export type SessionConnector = Pick<SshConnector, 'connect' | 'write' | 'resize' | 'close'>;
export type TerminalSessionSettings = {
  scrollbackLines: number;
  outputBufferBytes: number;
  resumeTtlMs: number;
  keepaliveIntervalMs: number;
  keepaliveCountMax: number;
};

export type TerminalPeer = {
  send: (payload: ServerMessage) => void;
  close: (code?: number, reason?: string) => void;
  isOpen: () => boolean;
};

export type TerminalSessionHandle = {
  id: string;
  write: (peer: TerminalPeer, data: string) => void;
  reply: (peer: TerminalPeer, restoreId: string, data: string) => void;
  resize: (peer: TerminalPeer, cols: number, rows: number) => void;
  detach: (peer: TerminalPeer) => void;
  completeRestore: (peer: TerminalPeer, restoreId: string, cols: number, rows: number) => void;
  acknowledgeOutput: (peer: TerminalPeer, restoreId: string, sequence: number) => void;
  suspend: (peer: TerminalPeer) => void;
  close: () => void;
};

type Attachment = {
  peer: TerminalPeer;
  restoreId: string;
  phase: 'snapshotting' | 'awaiting-ready' | 'resizing' | 'interactive' | 'suspended';
  output?: TerminalOutputFlow;
  timer?: NodeJS.Timeout;
};

export class ManagedTerminalSession implements TerminalSessionHandle {
  private connector: SessionConnector | undefined;
  private attachment: Attachment | undefined;
  private closeTimer: NodeJS.Timeout | undefined;
  private lifecycle: 'open' | 'ending' | 'closed' = 'open';
  private readonly state: TerminalState;
  private cols: number;
  private rows: number;

  readonly id: string;

  constructor(private readonly params: {
    id: string;
    target: SshTarget;
    cols: number;
    rows: number;
    settings: TerminalSessionSettings;
    onClosed: () => void;
    createConnector?: (params: SshConnectorParams) => SessionConnector;
  }) {
    this.id = params.id;
    this.cols = params.cols;
    this.rows = params.rows;
    this.state = new TerminalState(
      params.cols,
      params.rows,
      this.params.settings.scrollbackLines,
      this.params.settings.outputBufferBytes,
    );
  }

  connect() {
    const createConnector = this.params.createConnector ?? ((params: SshConnectorParams) => new SshConnector(params));
    this.connector = createConnector({
      target: this.params.target,
      cols: this.cols,
      rows: this.rows,
      keepaliveIntervalMs: this.params.settings.keepaliveIntervalMs,
      keepaliveCountMax: this.params.settings.keepaliveCountMax,
      onStatus: (message) => this.sendJson({ type: 'status', message }),
      onOutput: (data) => this.sendOutput(data),
      onError: (message, code) => {
        this.sendJson({ type: 'error', message, code });
        this.close();
      },
      onClose: () => this.finish(),
    });
    this.connector.connect();
  }

  attach(peer: TerminalPeer, resumed: boolean) {
    if (this.lifecycle !== 'open') {
      sendJson(peer, { type: 'error', message: 'Session already closed' });
      safeClose(peer);
      return;
    }
    this.cancelCloseTimer();
    const previous = this.attachment;
    this.clearAttachment();
    if (previous && previous.peer !== peer) safeClose(previous.peer, 4001, 'Terminal connection replaced');

    sendJson(peer, { type: 'session', sessionId: this.id, resumed });
    this.restore(peer);
  }

  private restore(peer: TerminalPeer) {
    this.clearAttachment();
    const attachment: Attachment = { peer, restoreId: randomUUID(), phase: 'snapshotting' };
    this.attachment = attachment;
    attachment.timer = setTimeout(() => {
      if (!this.isCurrent(attachment)) return;
      this.detach(peer);
      safeClose(peer, 1013, 'Terminal restore timed out');
    }, 30_000);
    attachment.timer.unref();
    void this.state.snapshot((snapshot) => {
      if (!this.isCurrent(attachment)) return;
      // Sending can synchronously detach a slow peer; never revive its state.
      attachment.phase = 'awaiting-ready';
      attachment.output = new TerminalOutputFlow(
        (output) => { if (this.isCurrent(attachment)) sendJson(peer, output); },
        () => { if (this.isCurrent(attachment) && this.lifecycle === 'open') this.restore(peer); },
      );
      sendJson(peer, { type: 'restore', restoreId: attachment.restoreId, ...snapshot });
    }).catch((error: unknown) => this.fail(error));
  }

  completeRestore(peer: TerminalPeer, restoreId: string, cols: number, rows: number) {
    const attachment = this.attachment;
    if (!attachment || attachment.peer !== peer || attachment.restoreId !== restoreId ||
      attachment.phase !== 'awaiting-ready' || this.lifecycle !== 'open') return;

    attachment.phase = 'resizing';
    void this.state.resize(cols, rows, () => {
      const dimensionsChanged = this.cols !== cols || this.rows !== rows;
      this.cols = cols;
      this.rows = rows;
      if (dimensionsChanged) this.connector?.resize(cols, rows);
      // Unsent output belongs to the old dimensions. Replace it with a
      // snapshot at the new dimensions instead of crossing the resize barrier.
      if ((dimensionsChanged && attachment.output?.hasPending) || attachment.output?.needsSnapshot) {
        attachment.output.invalidate();
        return;
      }
      attachment.phase = 'interactive';
      this.clearRestoreTimer(attachment);
      sendJson(peer, { type: 'restored', restoreId, cols, rows });
    }, () => this.isCurrent(attachment)).catch((error: unknown) => this.fail(error));
  }

  detach(peer: TerminalPeer) {
    if (this.lifecycle === 'closed' || this.attachment?.peer !== peer) return;
    this.clearAttachment();
    this.cancelCloseTimer();
    this.closeTimer = setTimeout(() => this.close(), this.params.settings.resumeTtlMs);
    this.closeTimer.unref();
  }

  acknowledgeOutput(peer: TerminalPeer, restoreId: string, sequence: number) {
    const attachment = this.attachment;
    if (attachment?.peer === peer && attachment.restoreId === restoreId) {
      attachment.output?.acknowledge(sequence);
    }
  }

  suspend(peer: TerminalPeer) {
    const attachment = this.attachment;
    if (attachment?.peer !== peer) return;
    this.clearRestoreTimer(attachment);
    attachment.phase = 'suspended';
    attachment.output = undefined;
  }

  write(peer: TerminalPeer, data: string) {
    // Input arriving during restoration is intentionally discarded, never replayed.
    if (this.lifecycle === 'open' && this.attachment?.peer === peer &&
      this.attachment.phase === 'interactive') this.connector?.write(data);
  }

  reply(peer: TerminalPeer, restoreId: string, data: string) {
    const attachment = this.attachment;
    if (this.lifecycle === 'open' && attachment?.peer === peer &&
      attachment.restoreId === restoreId && attachment.phase !== 'snapshotting' && attachment.phase !== 'suspended') {
      this.connector?.write(data);
    }
  }

  resize(peer: TerminalPeer, cols: number, rows: number) {
    const attachment = this.attachment;
    if (!attachment || attachment.peer !== peer || attachment.phase !== 'interactive' ||
      this.lifecycle !== 'open') return;
    void this.state.resize(cols, rows, () => {
      const dimensionsChanged = this.cols !== cols || this.rows !== rows;
      this.cols = cols;
      this.rows = rows;
      if (dimensionsChanged) this.connector?.resize(cols, rows);
      if (dimensionsChanged && attachment.output?.hasPending) attachment.output.invalidate();
    }, () => this.isCurrent(attachment)).catch((error: unknown) => this.fail(error));
  }

  close() {
    if (this.lifecycle === 'closed') return;
    this.lifecycle = 'closed';
    this.params.onClosed();
    this.cancelCloseTimer();
    const peer = this.attachment?.peer;
    this.clearAttachment();
    this.state.dispose();
    this.connector?.close();
    this.connector = undefined;
    if (peer) safeClose(peer, 1000, 'Terminal session closed');
  }

  isClosed() { return this.lifecycle !== 'open'; }

  private isCurrent(attachment: Attachment) {
    return this.lifecycle !== 'closed' && this.attachment === attachment && attachment.phase !== 'suspended';
  }

  private clearRestoreTimer(attachment: Attachment) {
    if (attachment.timer) clearTimeout(attachment.timer);
    attachment.timer = undefined;
  }

  private clearAttachment() {
    if (this.attachment) this.clearRestoreTimer(this.attachment);
    this.attachment = undefined;
  }

  private cancelCloseTimer() {
    if (this.closeTimer) clearTimeout(this.closeTimer);
    this.closeTimer = undefined;
  }

  private finish() {
    if (this.lifecycle !== 'open') return;
    this.lifecycle = 'ending';
    void this.state.flush(() => {
      const attachment = this.attachment;
      if (attachment && attachment.phase !== 'suspended' &&
        (attachment.output?.hasPending || attachment.output?.needsSnapshot)) {
        // SSH has exited, so no further acknowledgements can be required to
        // deliver its last screen. Send a final consistent snapshot, then close;
        // the browser drains received frames before reporting normal closure.
        void this.state.snapshot((snapshot) => {
          if (this.isCurrent(attachment)) {
            sendJson(attachment.peer, { type: 'restore', restoreId: randomUUID(), ...snapshot });
          }
          this.close();
        }).catch((error: unknown) => this.fail(error));
      } else {
        this.close();
      }
    }).catch((error: unknown) => this.fail(error));
  }

  private sendOutput(data: string) {
    void this.state.write(data, (output, sequence) => {
      if (this.attachment && this.attachment.phase !== 'snapshotting' && this.attachment.phase !== 'suspended') {
        this.attachment.output?.push(output, sequence);
      }
    }).catch((error: unknown) => this.fail(error));
  }

  private sendJson(payload: ServerMessage) {
    if (this.attachment) sendJson(this.attachment.peer, payload);
  }

  private fail(error: unknown) {
    if (this.lifecycle === 'closed') return;
    this.sendJson({ type: 'error', message: error instanceof Error ? error.message : 'Terminal state failed' });
    this.close();
  }
}

function safeClose(peer: TerminalPeer, code?: number, reason?: string) {
  if (peer.isOpen()) {
    peer.close(code, reason);
  }
}

function sendJson(peer: TerminalPeer, payload: ServerMessage) {
  if (peer.isOpen()) {
    peer.send(payload);
  }
}
