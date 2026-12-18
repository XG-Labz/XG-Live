import { WorkletSynthesizer } from 'spessasynth_lib';

const GM_BANK_ID = 'gm';
const ACCORDION_BANK_ID = 'accordion';

/**
 * Dual-bus SoundFont (SF2) + Web MIDI Output Synthesizer:
 * - Uses SpessaSynth WorkletSynthesizer with TimGM6mb.sf2 (or a custom SF2)
 * - Supports routing to Phone/Browser SF2, External USB-MIDI, or Both
 * - Separates Style channels (9-16) and Keyboard channels (0-2) into their respective DSP buses
 */
export class SynthEngine {
  constructor(dsp) {
    this.dsp = dsp;
    this.styleSynth = null;
    this.keysSynth = null;
    this.sf2Loaded = false;
    this.loadingPromise = null;

    this.outputMode = 'sf2'; // 'sf2' | 'midi' | 'both'
    this.midiAccess = null;
    this.selectedMidiOutId = null;
    this.selectedMidiInId = null;
    this.onMidiInputMessage = null;
    this.onMidiStateChange = null;
    this.onStatusChange = null;
    this._fallbackVoices = new Map();
    this._patchLoads = new Map(); // bankOffset -> Promise<boolean>
    /** Returns the saved custom SoundFont (ArrayBuffer) to apply at startup, or null. */
    this.getStartupModel = async () => null;
  }

  async init() {
    if (this.sf2Loaded) return true;
    if (this.loadingPromise) return this.loadingPromise;

    this.loadingPromise = (async () => {
      try {
        const ctx = await this.dsp.ensureInitialized();
        this.onStatusChange?.('Loading SoundFont...');

        await ctx.audioWorklet.addModule('/spessasynth_processor.min.js');

        // Create two lightweight WorkletSynthesizer instances so Style and Keys have independent DSP bus faders/meters
        this.styleSynth = new WorkletSynthesizer(ctx);
        this.keysSynth = new WorkletSynthesizer(ctx);

        // Must await isReady BEFORE adding soundbanks or sending MIDI messages
        await Promise.all([this.styleSynth.isReady, this.keysSynth.isReady]);

        await this._applyBuiltInModel();
        const custom = await this.getStartupModel();
        if (custom) await this._applyCustomModel(custom);

        this.styleSynth.connect(this.dsp.styleBus);
        this.keysSynth.connect(this.dsp.keysBus);

        // Ensure neutral pitch wheel & zero modulation on keyboard channels
        for (const ch of [0, 1]) {
          this.keysSynth.pitchWheel(ch, 8192);
          this.keysSynth.controllerChange(ch, 1, 0);
        }

        this.sf2Loaded = true;
        this.onStatusChange?.('SF2 Ready');
        return true;
      } catch (err) {
        console.error('SynthEngine init error:', err);
        this.onStatusChange?.('SF2 Error');
        this.loadingPromise = null;
        return false;
      }
    })();

    return this.loadingPromise;
  }

  async _fetchSoundFont(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Failed to load ${url}: ${res.status}`);
    return res.arrayBuffer();
  }

  /** addSoundBank detaches its buffer, so each synth gets its own copy. */
  async _addToBoth(buffer, id) {
    await Promise.all(
      [this.styleSynth, this.keysSynth].map((s) => s.soundBankManager.addSoundBank(buffer.slice(0), id)),
    );
  }

  /** TimGM plus our accordion presets, which take priority over TimGM's. */
  async _applyBuiltInModel() {
    const [gm, accordion] = await Promise.all([
      this._fetchSoundFont('/soundfonts/TimGM6mb.sf2'),
      this._fetchSoundFont('/soundfonts/patches/Accordion.sf2'),
    ]);
    await this._addToBoth(gm, GM_BANK_ID);
    await this._addToBoth(accordion, ACCORDION_BANK_ID);
    for (const synth of [this.styleSynth, this.keysSynth]) {
      const manager = synth.soundBankManager;
      const others = manager.priorityOrder.filter((id) => id !== ACCORDION_BANK_ID);
      manager.priorityOrder = [ACCORDION_BANK_ID, ...others];
    }
  }

  /** A custom SoundFont replaces the whole GM set, including the accordion override. */
  async _applyCustomModel(buffer) {
    await this._addToBoth(buffer, GM_BANK_ID);
    for (const synth of [this.styleSynth, this.keysSynth]) {
      const manager = synth.soundBankManager;
      if (manager.priorityOrder.includes(ACCORDION_BANK_ID)) {
        await manager.deleteSoundBank(ACCORDION_BANK_ID);
      }
    }
  }

  /** @param {ArrayBuffer|null} buffer custom SoundFont, or null for the built-in set */
  async setSoundModel(buffer) {
    if (!(await this.init())) return false;
    this.onStatusChange?.('Loading SoundFont...');
    try {
      this.allNotesOff('style');
      this.allNotesOff('keys');
      if (buffer) await this._applyCustomModel(buffer);
      else await this._applyBuiltInModel();
      this.onStatusChange?.('SF2 Ready');
      return true;
    } catch (err) {
      console.error('SoundFont switch error:', err);
      this.onStatusChange?.('SF2 Error');
      return false;
    }
  }

  /** Melodic bank-0 presets of the loaded set (HD patches sit on higher banks). */
  async listBankPresets() {
    // The list arrives by event shortly after a bank is added
    await new Promise((resolve) => setTimeout(resolve, 100));
    return this.keysSynth.presetList
      .filter((p) => p.bankMSB === 0 && p.bankLSB === 0 && !p.isGMGSDrum && !p.isDrum)
      .map((p) => ({ program: p.program, name: p.name }))
      .sort((a, b) => a.program - b.program);
  }

  async loadKeyboardPatch(url, bankOffset) {
    if (!(await this.init())) return false;
    if (!this._patchLoads.has(bankOffset)) {
      this._patchLoads.set(bankOffset, this._loadPatch(url, bankOffset));
    }
    return this._patchLoads.get(bankOffset);
  }

  async _loadPatch(url, bankOffset) {
    try {
      this.onStatusChange?.('Loading HD patch...');
      const buf = await this._fetchSoundFont(url);
      await this.keysSynth.soundBankManager.addSoundBank(buf, `patch-${bankOffset}`, bankOffset);
      this.onStatusChange?.('SF2 Ready (HD)');
      return true;
    } catch (err) {
      console.error('Failed to load HD patch:', err);
      this.onStatusChange?.('Patch Load Error');
      this._patchLoads.delete(bankOffset);
      return false;
    }
  }

  async initWebMidi() {
    if (!navigator.requestMIDIAccess) return null;
    try {
      this.midiAccess = await navigator.requestMIDIAccess({ sysex: true });
      this.midiAccess.onstatechange = () => {
        this._bindMidiInputs();
        this.onMidiStateChange?.(this.listMidiPorts());
      };
      this._bindMidiInputs();
      this.onMidiStateChange?.(this.listMidiPorts());
      return this.listMidiPorts();
    } catch {
      return null;
    }
  }

  listMidiPorts() {
    if (!this.midiAccess) return { inputs: [], outputs: [] };
    const inputs = Array.from(this.midiAccess.inputs.values()).map((p) => ({
      id: p.id, name: p.name || 'MIDI In',
    }));
    const outputs = Array.from(this.midiAccess.outputs.values()).map((p) => ({
      id: p.id, name: p.name || 'MIDI Out',
    }));
    if (!this.selectedMidiOutId && outputs.length) {
      const yamaha = outputs.find((o) => /yamaha|sx|genos|psr|tyros/i.test(o.name));
      this.selectedMidiOutId = (yamaha || outputs[0]).id;
    }
    return { inputs, outputs };
  }

  _bindMidiInputs() {
    if (!this.midiAccess) return;
    for (const input of this.midiAccess.inputs.values()) {
      input.onmidimessage = (ev) => {
        if (this.selectedMidiInId && input.id !== this.selectedMidiInId) return;
        this.onMidiInputMessage?.(ev.data, input.name);
      };
    }
  }

  _sendExternalMidi(bytes) {
    if (!this.midiAccess || !this.selectedMidiOutId) return;
    if (this.outputMode !== 'midi' && this.outputMode !== 'both') return;
    const out = this.midiAccess.outputs.get(this.selectedMidiOutId);
    if (out) {
      try { out.send(bytes); } catch {}
    }
  }

  _useSf2() {
    return this.outputMode === 'sf2' || this.outputMode === 'both';
  }

  _fallbackNoteOn(bus, channel, note, velocity) {
    const ctx = this.dsp.unlockSync();
    if (!ctx) return;
    const dest = bus === 'keys' ? this.dsp.keysBus : this.dsp.styleBus;
    if (!dest) return;

    const key = `${bus}:${channel}:${note}`;
    this._fallbackNoteOff(bus, channel, note);

    const now = ctx.currentTime;
    const freq = 440 * Math.pow(2, (note - 69) / 12);
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    if (channel === 9 || channel === 8) {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(note === 36 ? 110 : 220, now);
      osc.frequency.exponentialRampToValueAtTime(45, now + 0.09);
      gain.gain.setValueAtTime(Math.max(0.05, (velocity / 127) * 0.35), now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
      osc.connect(gain);
      gain.connect(dest);
      osc.start(now);
      osc.stop(now + 0.13);
      return;
    }

    osc.type = channel === 10 ? 'sawtooth' : 'triangle';
    osc.frequency.setValueAtTime(freq, now);
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.min(4800, freq * 4), now);

    const amp = Math.max(0.03, (velocity / 127) * 0.25);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(amp, now + 0.012);
    gain.gain.setTargetAtTime(amp * 0.65, now + 0.05, 0.2);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    osc.start(now);

    this._fallbackVoices.set(key, { osc, gain });
  }

  _fallbackNoteOff(bus, channel, note) {
    const key = `${bus}:${channel}:${note}`;
    const v = this._fallbackVoices.get(key);
    if (!v || !this.dsp.ctx) return;
    this._fallbackVoices.delete(key);
    const now = this.dsp.ctx.currentTime;
    try {
      v.gain.gain.cancelScheduledValues(now);
      v.gain.gain.setValueAtTime(v.gain.gain.value, now);
      v.gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.08);
      v.osc.stop(now + 0.09);
    } catch {}
  }

  noteOn(bus, channel, note, velocity) {
    const n = Math.max(0, Math.min(127, note | 0));
    const v = Math.max(0, Math.min(127, velocity | 0));
    if (this._useSf2()) {
      const synth = bus === 'keys' ? this.keysSynth : this.styleSynth;
      if (synth && this.sf2Loaded) {
        if (v > 0) synth.noteOn(channel, n, v);
        else synth.noteOff(channel, n);
      } else if (v > 0) {
        this._fallbackNoteOn(bus, channel, n, v);
      } else {
        this._fallbackNoteOff(bus, channel, n);
      }
    }
    this._sendExternalMidi([0x90 | (channel & 0x0F), n, v]);
  }

  noteOff(bus, channel, note) {
    const n = Math.max(0, Math.min(127, note | 0));
    if (this._useSf2()) {
      const synth = bus === 'keys' ? this.keysSynth : this.styleSynth;
      if (synth && this.sf2Loaded) {
        synth.noteOff(channel, n);
      } else {
        this._fallbackNoteOff(bus, channel, n);
      }
    }
    this._sendExternalMidi([0x80 | (channel & 0x0F), n, 0]);
  }

  programChange(bus, channel, program) {
    const p = Math.max(0, Math.min(127, program | 0));
    if (this._useSf2()) {
      const synth = bus === 'keys' ? this.keysSynth : this.styleSynth;
      synth?.programChange(channel, p);
    }
    this._sendExternalMidi([0xC0 | (channel & 0x0F), p]);
  }

  controlChange(bus, channel, cc, value) {
    const c = Math.max(0, Math.min(127, cc | 0));
    const v = Math.max(0, Math.min(127, value | 0));
    if (this._useSf2()) {
      const synth = bus === 'keys' ? this.keysSynth : this.styleSynth;
      synth?.controllerChange(channel, c, v);
    }
    this._sendExternalMidi([0xB0 | (channel & 0x0F), c, v]);
  }

  pitchBend(bus, channel, value14Bit) {
    const v = Math.max(0, Math.min(16383, value14Bit | 0));
    if (this._useSf2()) {
      const synth = bus === 'keys' ? this.keysSynth : this.styleSynth;
      if (synth && this.sf2Loaded) {
        synth.pitchWheel(channel, v);
      }
    }
    this._sendExternalMidi([0xE0 | (channel & 0x0F), v & 0x7F, (v >> 7) & 0x7F]);
  }

  sendRawStyleEvent(bytes) {
    if (!bytes || !bytes.length) return;
    const status = bytes[0];
    if (status >= 0xF0) {
      this._sendExternalMidi(bytes);
      return;
    }
    const cmd = status & 0xF0;
    const ch = status & 0x0F;
    if (cmd === 0x90 && bytes.length >= 3) {
      this.noteOn('style', ch, bytes[1], bytes[2]);
    } else if (cmd === 0x80 && bytes.length >= 2) {
      this.noteOff('style', ch, bytes[1]);
    } else if (cmd === 0xB0 && bytes.length >= 3) {
      this.controlChange('style', ch, bytes[1], bytes[2]);
    } else if (cmd === 0xC0 && bytes.length >= 2) {
      this.programChange('style', ch, bytes[1]);
    } else if (cmd === 0xE0 && bytes.length >= 3) {
      this.pitchBend('style', ch, bytes[1] | (bytes[2] << 7));
    }
  }

  allNotesOff(bus = 'style') {
    for (let ch = 0; ch < 16; ch++) {
      this.controlChange(bus, ch, 123, 0);
      this.controlChange(bus, ch, 120, 0);
    }
  }
}
