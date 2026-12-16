import { WorkletSynthesizer } from 'spessasynth_lib';

/**
 * Dual-bus SoundFont (SF2) + Web MIDI Output Synthesizer:
 * - Uses SpessaSynth WorkletSynthesizer with TimGM6mb.sf2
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
  }

  async init() {
    if (this.sf2Loaded) return true;
    if (this.loadingPromise) return this.loadingPromise;

    this.loadingPromise = (async () => {
      try {
        const ctx = await this.dsp.ensureInitialized();
        this.onStatusChange?.('Loading SoundFont...');

        await ctx.audioWorklet.addModule('/spessasynth_processor.min.js');

        const sf2Res = await fetch('/soundfonts/TimGM6mb.sf2');
        if (!sf2Res.ok) throw new Error(`Failed to load SF2: ${sf2Res.status}`);
        const sf2Buf = await sf2Res.arrayBuffer();

        // Create two lightweight WorkletSynthesizer instances so Style and Keys have independent DSP bus faders/meters
        this.styleSynth = new WorkletSynthesizer(ctx);
        this.keysSynth = new WorkletSynthesizer(ctx);

        await Promise.all([
          this.styleSynth.soundBankManager.addSoundBank(sf2Buf.slice(0), 'TimGM'),
          this.keysSynth.soundBankManager.addSoundBank(sf2Buf, 'TimGM'),
        ]);

        await Promise.all([this.styleSynth.isReady, this.keysSynth.isReady]);

        this.styleSynth.connect(this.dsp.styleBus);
        this.keysSynth.connect(this.dsp.keysBus);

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

  noteOn(bus, channel, note, velocity) {
    const n = Math.max(0, Math.min(127, note | 0));
    const v = Math.max(0, Math.min(127, velocity | 0));
    if (this._useSf2()) {
      const synth = bus === 'keys' ? this.keysSynth : this.styleSynth;
      if (synth) {
        if (v > 0) synth.noteOn(channel, n, v);
        else synth.noteOff(channel, n);
      }
    }
    this._sendExternalMidi([0x90 | (channel & 0x0F), n, v]);
  }

  noteOff(bus, channel, note) {
    const n = Math.max(0, Math.min(127, note | 0));
    if (this._useSf2()) {
      const synth = bus === 'keys' ? this.keysSynth : this.styleSynth;
      synth?.noteOff(channel, n);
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
      synth?.pitchWheel?.(channel, v & 0x7F, (v >> 7) & 0x7F);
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
