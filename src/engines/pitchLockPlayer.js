/**
 * Web Audio Pitch-Lock Player:
 * Plays an AudioBuffer at any target tempo ratio (targetBpm / sourceBpm)
 * while preserving original pitch using overlap-add (OLA) grain scheduling,
 * with zero-overhead direct playback when ratio is ~1.0, and short boundary ramps
 * to prevent clicks at section/loop seams.
 */
export class PitchLockPlayer {
  constructor(audioCtx, destinationNode) {
    this.ctx = audioCtx;
    this.destination = destinationNode;
    this.activeSources = new Set();
    this.grainTimer = null;
  }

  stopAll(fadeSec = 0.015) {
    if (this.grainTimer) {
      clearInterval(this.grainTimer);
      this.grainTimer = null;
    }
    const now = this.ctx.currentTime;
    for (const item of this.activeSources) {
      try {
        item.gain.gain.cancelScheduledValues(now);
        item.gain.gain.setValueAtTime(item.gain.gain.value, now);
        item.gain.gain.linearRampToValueAtTime(0, now + fadeSec);
        item.src.stop(now + fadeSec + 0.005);
      } catch {}
    }
    this.activeSources.clear();
  }

  /**
   * Play an AudioBuffer segment from `startOffsetSec` to `endOffsetSec`
   * stretched to `targetDurationSec` while keeping pitch locked.
   */
  playSegment(audioBuffer, {
    startOffsetSec = 0,
    endOffsetSec = null,
    sourceBpm = 100,
    targetBpm = 100,
    gainLevel = 1.0,
    loop = false,
    when = null,
  } = {}) {
    this.stopAll(0.012);

    const startTime = when ?? this.ctx.currentTime + 0.01;
    const endSec = endOffsetSec ?? audioBuffer.duration;
    const regionDur = Math.max(0.05, endSec - startOffsetSec);
    const ratio = Math.max(0.4, Math.min(2.5, targetBpm / Math.max(40, sourceBpm)));

    // Direct playback when tempo matches source (~1% tolerance)
    if (Math.abs(ratio - 1.0) < 0.015) {
      const src = this.ctx.createBufferSource();
      src.buffer = audioBuffer;
      src.loop = loop;
      if (loop) {
        src.loopStart = startOffsetSec;
        src.loopEnd = endSec;
      }
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0, startTime);
      g.gain.linearRampToValueAtTime(gainLevel, startTime + 0.008);
      src.connect(g);
      g.connect(this.destination);
      if (loop) {
        src.start(startTime, startOffsetSec);
      } else {
        src.start(startTime, startOffsetSec, regionDur);
      }
      const entry = { src, gain: g };
      this.activeSources.add(entry);
      src.onended = () => this.activeSources.delete(entry);
      return;
    }

    // Pitch-Lock OLA granular synthesis
    const grainDur = 0.065; // 65ms window
    const hopOut = grainDur * 0.5; // 50% overlap
    const hopIn = hopOut * ratio;

    let srcPos = startOffsetSec;
    let nextOutTime = startTime;

    const scheduleAhead = () => {
      const horizon = this.ctx.currentTime + 0.18;
      while (nextOutTime < horizon) {
        if (srcPos >= endSec) {
          if (loop) {
            srcPos = startOffsetSec + ((srcPos - startOffsetSec) % regionDur);
          } else {
            clearInterval(this.grainTimer);
            this.grainTimer = null;
            return;
          }
        }

        const playDur = Math.min(grainDur, endSec - srcPos);
        if (playDur > 0.012) {
          const src = this.ctx.createBufferSource();
          src.buffer = audioBuffer;
          const g = this.ctx.createGain();

          // Smooth raised-cosine-like envelope
          g.gain.setValueAtTime(0.0001, nextOutTime);
          g.gain.linearRampToValueAtTime(gainLevel, nextOutTime + playDur * 0.35);
          g.gain.setValueAtTime(gainLevel, nextOutTime + playDur * 0.65);
          g.gain.linearRampToValueAtTime(0.0001, nextOutTime + playDur);

          src.connect(g);
          g.connect(this.destination);
          src.start(nextOutTime, srcPos, playDur);

          const entry = { src, gain: g };
          this.activeSources.add(entry);
          src.onended = () => this.activeSources.delete(entry);
        }

        srcPos += hopIn;
        nextOutTime += hopOut;
      }
    };

    scheduleAhead();
    this.grainTimer = setInterval(scheduleAhead, 25);
  }
}
