import type { ClientMessage, ServerMessage, TerminalDimensions } from '../../../shared/terminal-protocol';

type RestoreMessage = Extract<ServerMessage, { type: 'restore' | 'restored' | 'output' }>;
type RestoreState =
  | { phase: 'waiting-snapshot' | 'closed' }
  | { phase: 'parsing-snapshot' | 'catching-up' | 'interactive'; restoreId: string; sequence: number };
export type RestorePhase = RestoreState['phase'];

/** The protocol controls the order of writes, without owning the xterm instance. */
export type TerminalSurface = {
  reset: (scrollback: number) => void;
  resize: (size: TerminalDimensions) => void;
  measure: () => TerminalDimensions | undefined;
  write: (data: string, complete: () => void) => void;
};

type RestoreOptions = {
  terminal: TerminalSurface;
  send: (message: ClientMessage) => Promise<void>;
  onInput: (data: string) => void;
  onPhaseChange: (phase: RestorePhase) => void;
};

/** Owns recovery order and permissions; it has no socket, DOM or React lifecycle. */
export class TerminalRestoreController {
  private state: RestoreState = { phase: 'waiting-snapshot' };
  private writeSource: 'snapshot' | 'live' | undefined;
  private finishWrite: (() => void) | undefined;

  constructor(private readonly options: RestoreOptions) {}

  get interactive() { return this.state.phase === 'interactive'; }
  get acceptsSideEffects() {
    return this.writeSource !== 'snapshot' &&
      (this.state.phase === 'catching-up' || this.interactive);
  }

  async handle(message: RestoreMessage) {
    if (this.state.phase === 'closed') return;
    const { terminal } = this.options;
    switch (message.type) {
      case 'restore': {
        if (this.state.phase !== 'waiting-snapshot' &&
          ((this.state.phase !== 'interactive' && this.state.phase !== 'catching-up') ||
            this.state.restoreId === message.restoreId)) throw new Error('Unexpected terminal snapshot');
        const state = { phase: 'parsing-snapshot', restoreId: message.restoreId, sequence: message.sequence } as const;
        this.transition(state);
        // A retained terminal may still be parsing writes from the old connection.
        await this.write('', 'snapshot');
        if (!this.isCurrent(state)) return;
        terminal.reset(message.scrollback);
        terminal.resize(message);
        await this.write(message.data, 'snapshot');
        if (!this.isCurrent(state)) return;
        this.transition({ ...state, phase: 'catching-up' });
        const dimensions = terminal.measure() ?? message;
        await this.options.send({ type: 'restore-ready', restoreId: message.restoreId,
          cols: dimensions.cols, rows: dimensions.rows });
        return;
      }
      case 'restored': {
        if (this.state.phase !== 'catching-up' || message.restoreId !== this.state.restoreId) {
          throw new Error('Unexpected restore acknowledgement');
        }
        terminal.resize(message);
        this.transition({ ...this.state, phase: 'interactive' });
        return;
      }
      case 'output': {
        const state = this.state;
        if ((state.phase !== 'catching-up' && state.phase !== 'interactive') ||
          message.firstSequence !== state.sequence + 1 || message.sequence < message.firstSequence) {
          throw new Error('Terminal output sequence mismatch');
        }
        await this.write(message.data, 'live');
        if (this.isCurrent(state)) {
          state.sequence = message.sequence;
          await this.options.send({ type: 'output-ack', restoreId: state.restoreId, sequence: message.sequence });
        }
      }
    }
  }

  onTerminalData(data: string) {
    if (this.writeSource === 'snapshot' || this.state.phase === 'closed') return;
    if (this.writeSource === 'live' && this.state.phase === 'catching-up') {
      void this.options.send({ type: 'terminal-reply', restoreId: this.state.restoreId, data });
    } else if (this.interactive) {
      this.options.onInput(data);
    }
  }

  close() {
    if (this.state.phase === 'closed') return;
    this.transition({ phase: 'closed' });
    this.finishWrite?.();
    this.finishWrite = undefined;
  }

  private transition(state: RestoreState) {
    this.state = state;
    this.options.onPhaseChange(state.phase);
  }

  private isCurrent(state: RestoreState) { return this.state === state; }

  private async write(data: string, source: 'snapshot' | 'live') {
    this.writeSource = source;
    try {
      await new Promise<void>((resolve) => {
        this.finishWrite = resolve;
        this.options.terminal.write(data, resolve);
      });
    } finally {
      this.finishWrite = undefined;
      this.writeSource = undefined;
    }
  }
}
