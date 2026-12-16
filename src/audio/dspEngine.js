/**
 * Master Web Audio DSP Engine:
 * - Separate buses for Style (.sty/.aus), Multipads, and Live Keyboard
 * - Auto-level normalization
 * - 7-Band Graphic EQ (60, 120, 250, 1k, 3k, 8k, 16k Hz, ±12 dB)
 * - Toggleable Dynamics Compressor + Always-On Peak Protection Limiter
 * - Stereo L/R dBFS meters + FFT Spectrum Analyser + EQ frequency response curve
 */
export const EQ_BANDS = [60, 120, 250, 1000, 3000, 8000, 16000];

export const EQ_PRESETS = {
  Flat: [0, 0, 0, 0, 0, 0, 0],
  'Live PA': [3, 2, -1, 0, 2, 3, 2],
  Headphones: [2, 1, 0, 1, 2, 2, 3],
  Studio: [1, 0, 0, 0, 1, 2, 1],
  Outdoor: [4, 3, 0, 1, 3, 4, 2],
};

export class DspEngine {
  constructor() {
    this.ctx = null;
    this.styleBus = null;
    this.padsBus = null;
    this.keysBus = null;

    this.styleMeterAnalyser = null;
    this.padsMeterAnalyser = null;
    this.keysMeterAnalyser = null;

    this.autoLevelGain = null;
    this.eqFilters = [];
    this.compressor = null;
    this.limiter = null;
    this.masterGain = null;

    this.splitter = null;
    this.analyserL = null;
    this.analyserR = null;
    this.fftAnalyser = null;

    this.compressorEnabled = true;
    this.autoLevelEnabled = false;
    this.masterVolume = 0.8;
    this.styleBusVol = 0.85;
    this.padsBusVol = 0.85;
    this.keysBusVol = 0.9;
    this.styleMuted = false;
    this.padsMuted = false;
    this.keysMuted = false;
    this.eqGains = [0, 0, 0, 0, 0, 0, 0];

    this._meterBuf = new Float32Array(1024);
  }

  /**
   * Must be called synchronously inside a user gesture (pointerdown/touchstart/click)
   * so iOS Safari / Android Chrome unlock Web Audio immediately.
   */
  unlockSync() {
    if (typeof navigator !== 'undefined' && navigator.audioSession) {
      try {
        navigator.audioSession.type = 'playback';
      } catch {}
    }

    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx({ latencyHint: 'interactive' });
      this._buildGraph();
    }

    if (this.ctx.state !== 'running') {
      try {
        this.ctx.resume();
      } catch {}
    }

    if (!this._unlocked && this.ctx) {
      try {
        const buf = this.ctx.createBuffer(1, 1, this.ctx.sampleRate);
        const src = this.ctx.createBufferSource();
        src.buffer = buf;
        src.connect(this.ctx.destination);
        src.start(0);
        this._unlocked = true;
      } catch {}
    }
    return this.ctx;
  }

  async ensureInitialized() {
    this.unlockSync();
    if (this.ctx && this.ctx.state !== 'running') {
      try {
        await this.ctx.resume();
      } catch {}
    }
    return this.ctx;
  }

  _buildGraph() {

    // Buses
    this.styleBus = this.ctx.createGain();
    this.padsBus = this.ctx.createGain();
    this.keysBus = this.ctx.createGain();

    this.styleMeterAnalyser = this.ctx.createAnalyser();
    this.styleMeterAnalyser.fftSize = 512;
    this.padsMeterAnalyser = this.ctx.createAnalyser();
    this.padsMeterAnalyser.fftSize = 512;
    this.keysMeterAnalyser = this.ctx.createAnalyser();
    this.keysMeterAnalyser.fftSize = 512;

    this.autoLevelGain = this.ctx.createGain();
    this.autoLevelGain.gain.value = 1.0;

    // 7-band Biquad EQ
    let prevNode = this.autoLevelGain;
    this.eqFilters = EQ_BANDS.map((freq, idx) => {
      const f = this.ctx.createBiquadFilter();
      if (idx === 0) f.type = 'lowshelf';
      else if (idx === EQ_BANDS.length - 1) f.type = 'highshelf';
      else {
        f.type = 'peaking';
        f.Q.value = 1.1;
      }
      f.frequency.value = freq;
      f.gain.value = this.eqGains[idx];
      prevNode.connect(f);
      prevNode = f;
      return f;
    });

    // Compressor (toggleable)
    this.compressor = this.ctx.createDynamicsCompressor();
    this.compressor.threshold.value = -18;
    this.compressor.knee.value = 12;
    this.compressor.ratio.value = 3.5;
    this.compressor.attack.value = 0.008;
    this.compressor.release.value = 0.16;

    // Peak Protection Limiter (always on)
    this.limiter = this.ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -1.5;
    this.limiter.knee.value = 0;
    this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.001;
    this.limiter.release.value = 0.06;

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.masterVolume;

    // Metering & FFT
    this.splitter = this.ctx.createChannelSplitter(2);
    this.analyserL = this.ctx.createAnalyser();
    this.analyserL.fftSize = 512;
    this.analyserR = this.ctx.createAnalyser();
    this.analyserR.fftSize = 512;
    this.fftAnalyser = this.ctx.createAnalyser();
    this.fftAnalyser.fftSize = 2048;
    this.fftAnalyser.smoothingTimeConstant = 0.78;

    // Wire buses -> autoLevelGain
    this.styleBus.connect(this.styleMeterAnalyser);
    this.styleMeterAnalyser.connect(this.autoLevelGain);

    this.padsBus.connect(this.padsMeterAnalyser);
    this.padsMeterAnalyser.connect(this.autoLevelGain);

    this.keysBus.connect(this.keysMeterAnalyser);
    this.keysMeterAnalyser.connect(this.autoLevelGain);

    // Wire EQ -> Compressor -> Limiter -> Master -> Destination & Analysers
    this._rewireDynamics();
    this.limiter.connect(this.masterGain);
    this.masterGain.connect(this.ctx.destination);
    this.masterGain.connect(this.fftAnalyser);
    this.masterGain.connect(this.splitter);
    this.splitter.connect(this.analyserL, 0);
    this.splitter.connect(this.analyserR, 1);

    this._applyBusGains();
  }

  _rewireDynamics() {
    if (!this.eqFilters.length) return;
    const eqOut = this.eqFilters[this.eqFilters.length - 1];
    try { eqOut.disconnect(); } catch {}
    try { this.compressor.disconnect(); } catch {}

    if (this.compressorEnabled) {
      eqOut.connect(this.compressor);
      this.compressor.connect(this.limiter);
    } else {
      eqOut.connect(this.limiter);
    }
  }

  _applyBusGains() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.styleBus.gain.setTargetAtTime(this.styleMuted ? 0 : this.styleBusVol, now, 0.015);
    this.padsBus.gain.setTargetAtTime(this.padsMuted ? 0 : this.padsBusVol, now, 0.015);
    this.keysBus.gain.setTargetAtTime(this.keysMuted ? 0 : this.keysBusVol, now, 0.015);
    this.masterGain.gain.setTargetAtTime(this.masterVolume, now, 0.015);
  }

  setBusVolume(bus, val01) {
    const v = Math.max(0, Math.min(1.2, val01));
    if (bus === 'style') this.styleBusVol = v;
    else if (bus === 'pads') this.padsBusVol = v;
    else if (bus === 'keys') this.keysBusVol = v;
    else if (bus === 'master') this.masterVolume = v;
    this._applyBusGains();
  }

  setBusMuted(bus, muted) {
    if (bus === 'style') this.styleMuted = muted;
    else if (bus === 'pads') this.padsMuted = muted;
    else if (bus === 'keys') this.keysMuted = muted;
    this._applyBusGains();
  }

  setEqBand(idx, db) {
    const clamped = Math.max(-12, Math.min(12, db));
    this.eqGains[idx] = clamped;
    if (this.eqFilters[idx]) {
      this.eqFilters[idx].gain.setTargetAtTime(clamped, this.ctx.currentTime, 0.02);
    }
  }

  applyEqPreset(name) {
    const vals = EQ_PRESETS[name];
    if (!vals) return;
    vals.forEach((db, i) => this.setEqBand(i, db));
  }

  setCompressorEnabled(enabled) {
    this.compressorEnabled = enabled;
    this._rewireDynamics();
  }

  setAutoLevel(enabled) {
    this.autoLevelEnabled = enabled;
    if (this.autoLevelGain && this.ctx) {
      this.autoLevelGain.gain.setTargetAtTime(enabled ? 1.18 : 1.0, this.ctx.currentTime, 0.05);
    }
  }

  _readDbfs(analyser) {
    if (!analyser) return -60;
    const len = analyser.fftSize;
    if (this._meterBuf.length < len) this._meterBuf = new Float32Array(len);
    analyser.getFloatTimeDomainData(this._meterBuf);
    let peak = 0;
    for (let i = 0; i < len; i++) {
      const a = Math.abs(this._meterBuf[i]);
      if (a > peak) peak = a;
    }
    if (peak < 1e-4) return -60;
    return Math.max(-60, Math.min(0, 20 * Math.log10(peak)));
  }

  getMeterSnapshot() {
    if (!this.ctx) {
      return {
        styleDb: -60, padsDb: -60, keysDb: -60,
        masterL: -60, masterR: -60,
        compGr: 0, limiterGr: 0,
      };
    }
    return {
      styleDb: this._readDbfs(this.styleMeterAnalyser),
      padsDb: this._readDbfs(this.padsMeterAnalyser),
      keysDb: this._readDbfs(this.keysMeterAnalyser),
      masterL: this._readDbfs(this.analyserL),
      masterR: this._readDbfs(this.analyserR),
      compGr: this.compressorEnabled ? Math.min(0, this.compressor.reduction) : 0,
      limiterGr: Math.min(0, this.limiter.reduction),
    };
  }

  getEqResponseCurve(frequencies) {
    const mag = new Float32Array(frequencies.length);
    mag.fill(1);
    if (!this.eqFilters.length) return mag;
    const tmpMag = new Float32Array(frequencies.length);
    const tmpPhase = new Float32Array(frequencies.length);
    for (const filter of this.eqFilters) {
      filter.getFrequencyResponse(frequencies, tmpMag, tmpPhase);
      for (let i = 0; i < frequencies.length; i++) {
        mag[i] *= tmpMag[i];
      }
    }
    return mag;
  }
}
