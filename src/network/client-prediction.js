import { FIXED_DT } from '../../shared/network-messages.js';
import { InputBuffer } from './input-buffer.js';

export class ClientPrediction {
  constructor({ simulate, getState, setState, send = () => {}, correctionThreshold = 0.35, now = () => Date.now(), correctionDuration = 120 } = {}) {
    this.simulate = simulate;
    this.getState = getState;
    this.setState = setState;
    this.send = send;
    this.now = now;
    this.correctionThreshold = correctionThreshold;
    this.correctionDuration = correctionDuration;
    this.inputBuffer = new InputBuffer();
    this.nextSequence = 0;
    this.localTick = 0;
    this.lastConfirmedInput = -1;
    this.lastServerTick = -1;
    this.lastCorrectionAt = -Infinity;
    this.reconciliations = 0;
    this.largeCorrections = 0;
    this.averageError = 0;
  }

  update(input) {
    const nextInput = { ...input, sequence: this.nextSequence++, tick: this.localTick++ };
    this.inputBuffer.add(nextInput);
    this.simulate(nextInput, FIXED_DT);
    this.send(nextInput);
    return nextInput;
  }

  reconcile(snapshot) {
    if (!snapshot || snapshot.lastProcessedInput < this.lastConfirmedInput) return false;
    if (Number.isFinite(snapshot.serverTick) && snapshot.serverTick <= this.lastServerTick) return false;
    if (Number.isFinite(snapshot.serverTick)) this.lastServerTick = snapshot.serverTick;
    const before = this.getState();
    const ageMs = Number.isFinite(snapshot.receivedAt)
      ? Math.min(150, Math.max(0, this.now() - snapshot.receivedAt))
      : 0;
    const ageSeconds = ageMs / 1000;
    const linearVelocity = snapshot.linearVelocity ?? { x: 0, y: 0, z: 0 };
    const currentServerState = {
      ...snapshot,
      position: {
        x: snapshot.position.x + (linearVelocity.x ?? 0) * ageSeconds,
        y: snapshot.position.y + (linearVelocity.y ?? 0) * ageSeconds,
        z: snapshot.position.z + (linearVelocity.z ?? 0) * ageSeconds,
      },
    };
    this.inputBuffer.acknowledge(snapshot.lastProcessedInput);
    const error = Math.hypot(
      before.position.x - currentServerState.position.x,
      before.position.y - currentServerState.position.y,
      before.position.z - currentServerState.position.z,
    );
    if (error > this.correctionThreshold && this.now() - this.lastCorrectionAt >= 250) {
      this.setState(currentServerState, { smooth: true, duration: this.correctionDuration });
      this.lastCorrectionAt = this.now();
      for (const input of this.inputBuffer.values()) this.simulate(input, FIXED_DT);
    }
    this.averageError = (this.averageError * this.reconciliations + error) / (this.reconciliations + 1);
    this.reconciliations += 1;
    if (error > 1) this.largeCorrections += 1;
    this.lastConfirmedInput = snapshot.lastProcessedInput;
    return true;
  }
}
