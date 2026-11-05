import type { ServerMessage } from '../../shared/terminal-protocol';

type Output = Extract<ServerMessage, { type: 'output' }>;
const MAX_IN_FLIGHT_MESSAGES = 8;
const MAX_IN_FLIGHT_BYTES = 256 * 1024;
const MAX_PENDING_BYTES = 256 * 1024;
const MAX_PENDING_CHUNKS = 2048;

/** Counts terminal consumption, rather than completion of a socket send. */
export class TerminalOutputFlow {
  private readonly inFlight = new Map<number, number>();
  private inFlightBytes = 0;
  private pending: string[] = [];
  private pendingBytes = 0;
  private firstSequence = 0;
  private sequence = 0;
  private resyncNeeded = false;
  private resyncRequested = false;

  constructor(
    private readonly send: (output: Output) => void,
    private readonly resync: () => void,
  ) {}

  get hasPending() { return this.pending.length > 0; }
  get needsSnapshot() { return this.resyncNeeded; }

  push(data: string, sequence: number) {
    if (this.resyncNeeded) return;
    const bytes = Buffer.byteLength(data);
    if (!this.hasPending && this.canSend(bytes)) {
      this.publish({ type: 'output', data, firstSequence: sequence, sequence }, bytes);
      return;
    }
    if (this.pendingBytes + bytes > MAX_PENDING_BYTES || this.pending.length >= MAX_PENDING_CHUNKS) {
      this.invalidate();
      return;
    }
    if (!this.hasPending) this.firstSequence = sequence;
    this.sequence = sequence;
    this.pending.push(data);
    this.pendingBytes += bytes;
  }

  acknowledge(sequence: number) {
    const bytes = this.inFlight.get(sequence);
    // Unknown and duplicate acknowledgements must never release capacity.
    if (bytes === undefined) return;
    this.inFlight.delete(sequence);
    this.inFlightBytes -= bytes;
    if (this.hasPending && this.canSend(this.pendingBytes)) {
      const output: Output = { type: 'output', data: this.pending.join(''),
        firstSequence: this.firstSequence, sequence: this.sequence };
      const pendingBytes = this.pendingBytes;
      this.pending = [];
      this.pendingBytes = 0;
      this.publish(output, pendingBytes);
    }
    this.requestSnapshotIfDrained();
  }

  /** A new snapshot replaces the whole pending range, never a partial VT stream. */
  invalidate() {
    this.resyncNeeded = true;
    this.pending = [];
    this.pendingBytes = 0;
    this.requestSnapshotIfDrained();
  }

  private canSend(bytes: number) {
    return this.inFlight.size < MAX_IN_FLIGHT_MESSAGES &&
      this.inFlightBytes + bytes <= MAX_IN_FLIGHT_BYTES;
  }

  private publish(output: Output, bytes: number) {
    this.inFlight.set(output.sequence, bytes);
    this.inFlightBytes += bytes;
    this.send(output);
  }

  private requestSnapshotIfDrained() {
    if (!this.resyncNeeded || this.inFlight.size || this.resyncRequested) return;
    this.resyncRequested = true;
    this.resync();
  }
}
