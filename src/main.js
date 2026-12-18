import { DspEngine, EQ_BANDS, EQ_PRESETS } from './audio/dspEngine.js';
import { SynthEngine } from './audio/synthEngine.js';
import {
  CHORD_ROOTS,
  CHORD_TYPES,
  SECTION_LABELS,
  SECTION_ORDER,
  STYLE_CHANNELS,
  parseStyFile,
} from './engines/styParser.js';
import { parseAusFile } from './engines/ausParser.js';
import { ArrangerEngine } from './engines/arrangerEngine.js';
import { createBuiltInAusDemo, createBuiltInStyDemos } from './engines/demoStyles.js';
import { HD_PATCHES, PlayableKeyboard, QUICK_VOICES } from './ui/keyboard.js';
import { MultipadStudio } from './ui/multipadStudio.js';
import { createSoundModelPicker } from './ui/soundModels.js';
import {
  deleteImportedStyle,
  getAllImportedStyles,
  loadWorkspaceState,
  saveImportedStyle,
  saveWorkspaceState,
} from './storage/libraryDb.js';

const dsp = new DspEngine();
const synth = new SynthEngine(dsp);
const arranger = new ArrangerEngine(dsp, synth);
const multipads = new MultipadStudio(dsp, arranger);
const keyboard = new PlayableKeyboard(document.getElementById('pianoContainer'), synth, arranger);

// App state
const state = {
  styles: [],
  selectedStyleId: null,
  categories: ['Worship', 'Bhajan', 'Qawwali', 'Kerwa', 'Dadra', 'Punjabi', 'Western'],
  favourites: new Set(),
  recentIds: [],
  regBank: 0,
  regMemoryArmed: false,
  registrations: Array(64).fill(null),
  activeRegSlot: null,
  setlist: [],
  setlistIdx: -1,
  midiBindings: {}, // actionId -> { type: 'note'|'cc', ch, num }
  learningAction: null,
  vizQuality: 'standard',
  tapTimes: [],
};

// 35 MIDI Learn Targets
const MIDI_LEARN_TARGETS = [
  { id: 'start', label: 'Start / Stop' },
  { id: 'stop', label: 'Stop' },
  { id: 'fade', label: 'Fade Out' },
  { id: 'tempoMinus', label: 'Tempo −' },
  { id: 'tempoPlus', label: 'Tempo +' },
  { id: 'tapTempo', label: 'Tap Tempo' },
  { id: 'stopPads', label: 'Stop All Pads' },
  ...SECTION_ORDER.map((s) => ({ id: `sec:${s}`, label: `Section: ${SECTION_LABELS[s]}` })),
  ...Array.from({ length: 8 }, (_, i) => ({ id: `pad:${i}`, label: `Pad ${i + 1}` })),
  ...Array.from({ length: 8 }, (_, i) => ({ id: `reg:${i}`, label: `Reg ${i + 1}` })),
];

const $ = (id) => document.getElementById(id);

function setStatus(text) {
  $('statusText').textContent = text;
}

synth.onStatusChange = (msg) => setStatus(msg);

// ---------- Init & Persistence ----------
async function bootstrap() {
  const savedCats = await loadWorkspaceState('categories');
  if (Array.isArray(savedCats)) state.categories = savedCats;

  const savedFavs = await loadWorkspaceState('favourites');
  if (Array.isArray(savedFavs)) state.favourites = new Set(savedFavs);

  const savedRegs = await loadWorkspaceState('registrations');
  if (Array.isArray(savedRegs) && savedRegs.length === 64) state.registrations = savedRegs;

  const savedSetlist = await loadWorkspaceState('setlist');
  if (Array.isArray(savedSetlist)) state.setlist = savedSetlist;

  const savedBindings = await loadWorkspaceState('midiBindings');
  if (savedBindings && typeof savedBindings === 'object') state.midiBindings = savedBindings;

  // Load built-in .sty demos
  state.styles = [...createBuiltInStyDemos()];

  // Load persisted user .sty/.aus files from IndexedDB
  const imported = await getAllImportedStyles();
  for (const rec of imported) {
    try {
      if (rec.kind === 'sty') {
        const parsed = parseStyFile(rec.buffer, rec.fileName);
        parsed.id = rec.id;
        parsed.category = rec.category || 'Western';
        parsed.isUser = true;
        state.styles.push(parsed);
      } else if (rec.kind === 'aus') {
        state.styles.push({
          id: rec.id,
          kind: 'aus',
          name: rec.name,
          category: rec.category || 'Kerwa',
          formatVersion: 'AUS PCM',
          initialTempoBpm: rec.bpm || 100,
          timeSignatureNumerator: 4,
          timeSignatureDenominator: 4,
          sections: {},
          _rawBuffer: rec.buffer,
          _fileName: rec.fileName,
          isUser: true,
        });
      }
    } catch {}
  }

  await soundModels.restore();
  populateQuickChordPads();
  renderSectionButtons();
  renderStyChannels();
  renderEqSliders();
  renderSectionLevels();
  renderCategoryFilter();
  renderStyleList();
  renderPads();
  renderRegistrations();
  renderSetlist();
  renderMidiLearnGrid();

  if (state.styles.length > 0) {
    selectStyle(state.styles[0].id);
  }

  await synth.initWebMidi();
  requestAnimationFrame(meterLoop);
}

// ---------- Audio / Style Selection ----------
async function ensureAusDemoLoaded() {
  const hasAusDemo = state.styles.some((s) => s.id === 'demo-aus-kerwa-100');
  if (!hasAusDemo && dsp.ctx) {
    state.styles.splice(1, 0, createBuiltInAusDemo(dsp.ctx));
    renderStyleList();
  }
}

async function selectStyle(id, { keepBpm = false } = {}) {
  const style = state.styles.find((s) => s.id === id);
  if (!style) return;

  if (style.kind === 'aus' && style._rawBuffer && Object.keys(style.sections).length === 0) {
    const ctx = await dsp.ensureInitialized();
    const decoded = await parseAusFile(style._rawBuffer, style._fileName, ctx);
    style.sections = decoded.sections;
    style.initialTempoBpm = decoded.initialTempoBpm;
  }

  state.selectedStyleId = id;
  state.recentIds = [id, ...state.recentIds.filter((x) => x !== id)].slice(0, 12);
  arranger.loadStyle(style, { keepBpm });
  updateStyleUI();
  renderStyleList();
}

// ---------- UI Rendering ----------
/** @param {Array<{program:number,name:string}>|null} customPresets null = built-in set */
function populateVoiceSelectors(customPresets = null) {
  const group = (label, voices) => {
    const el = document.createElement('optgroup');
    el.label = label;
    el.append(...voices.map(([value, name]) => new Option(name, value)));
    return el;
  };
  const hd = group('Yamaha-Style HD Patches', HD_PATCHES.map((p) => [p.id, p.name]));
  const gm = customPresets?.length
    ? group('Loaded SoundFont', customPresets.map((p) => [p.program, p.name]))
    : group('General MIDI', QUICK_VOICES.map((v) => [v.prog, v.name]));

  for (const [id, voice] of [['selRight1', keyboard.right1Voice], ['selRight2', keyboard.right2Voice]]) {
    const select = $(id);
    select.replaceChildren(hd.cloneNode(true), gm.cloneNode(true));
    select.value = voice;
    if (select.selectedIndex === -1) {
      select.value = String((customPresets?.[0] ?? QUICK_VOICES[0]).program ?? 0);
      if (id === 'selRight1') keyboard.setRight1Voice(select.value);
      else keyboard.setRight2Voice(select.value);
    }
  }
}

const soundModels = createSoundModelPicker({
  synth,
  onChange: (presets) => {
    populateVoiceSelectors(presets);
    // Swapping banks resets the synths, so restore style setup and keyboard voices
    if (!synth.sf2Loaded) return;
    arranger.stop();
    if (arranger.style) arranger.loadStyle(arranger.style, { keepBpm: true });
    keyboard.setRight1Voice(keyboard.right1Voice);
    keyboard.setRight2Voice(keyboard.right2Voice);
  },
});

function populateQuickChordPads() {
  const presets = [
    { root: 0, type: 'major', label: 'C' },
    { root: 2, type: 'minor', label: 'Dm' },
    { root: 4, type: 'minor', label: 'Em' },
    { root: 5, type: 'major', label: 'F' },
    { root: 7, type: 'major', label: 'G' },
    { root: 9, type: 'minor', label: 'Am' },
    { root: 7, type: 'dom7', label: 'G7' },
    { root: 10, type: 'major', label: 'Bb' },
    { root: 3, type: 'major', label: 'Eb' },
    { root: 8, type: 'major', label: 'Ab' },
    { root: 2, type: 'dom7', label: 'D7' },
    { root: 0, type: 'sus4', label: 'Csus4' },
  ];
  $('quickChordPads').innerHTML = presets
    .map(
      (p, i) =>
        `<button class="chord-pad-btn ${i === 0 ? 'active' : ''}" data-root="${p.root}" data-type="${p.type}">${p.label}</button>`
    )
    .join('');

  $('quickChordPads').addEventListener('click', (e) => {
    const btn = e.target.closest('.chord-pad-btn');
    if (!btn) return;
    const root = parseInt(btn.dataset.root, 10);
    const type = btn.dataset.type;
    arranger.setChord(root, type);
    $('quickChordPads').querySelectorAll('.chord-pad-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    const rLabel = CHORD_ROOTS[root]?.label || 'C';
    const tLabel = CHORD_TYPES.find((t) => t.id === type)?.short || type;
    $('kbChordPill').textContent = `Chord: ${rLabel} ${tLabel}`;
    $('lblActiveChord').textContent = `${rLabel} ${tLabel}`;
  });
}

function renderSectionButtons() {
  const makeBtn = (sec) =>
    `<button class="sec-btn" data-sec="${sec}">${SECTION_LABELS[sec]}</button>`;

  $('rowIntros').innerHTML = ['intro1', 'intro2', 'intro3'].map(makeBtn).join('');
  $('rowMains').innerHTML = ['mainA', 'mainB', 'mainC', 'mainD'].map(makeBtn).join('');
  $('rowFills').innerHTML = ['fillInAA', 'fillInBB', 'fillInCC', 'fillInDD', 'fillInBreak'].map(makeBtn).join('');
  $('rowEndings').innerHTML = ['ending1', 'ending2', 'ending3'].map(makeBtn).join('');

  document.querySelector('.section-grid-group').addEventListener('click', (e) => {
    const btn = e.target.closest('.sec-btn');
    if (!btn || btn.disabled) return;
    arranger.requestSection(btn.dataset.sec);
  });
}

function updateStyleUI() {
  const s = arranger.style;
  if (!s) return;
  const secCount = Object.keys(s.sections || {}).length;
  $('lblStyleName').innerHTML = `${s.name} <span class="badge ${s.kind === 'sty' ? 'badge-mint' : 'badge-amber'}">${s.kind.toUpperCase()}</span>`;
  $('lblStyleMeta').textContent = `${secCount} sections · ${s.timeSignatureNumerator}/${s.timeSignatureDenominator} · ${arranger.tempoBpm} BPM · ${s.formatVersion}`;
  $('inpBpm').value = arranger.tempoBpm;

  $('lblCurrentSection').textContent = arranger.isCountingIn
    ? `Count-in (${arranger.countInBarsLeft})`
    : SECTION_LABELS[arranger.activeSection] || arranger.activeSection;

  $('lblNextSection').textContent = arranger.queuedSection
    ? SECTION_LABELS[arranger.queuedSection]
    : arranger.queuedStyleSwitch
    ? `Next: ${arranger.queuedStyleSwitch.style.name}`
    : '—';

  const rLabel = CHORD_ROOTS[arranger.chordRoot]?.label || 'C';
  const tLabel = CHORD_TYPES.find((t) => t.id === arranger.chordType)?.short || arranger.chordType;
  $('lblActiveChord').textContent = `${rLabel} ${tLabel}`;
  $('kbChordPill').textContent = `Chord: ${rLabel} ${tLabel}`;

  const curSecObj = s.sections?.[arranger.activeSection];
  const totalBars = curSecObj?.barCount || 1;
  $('lblBarCounter').textContent = `Bar ${arranger.currentBar} / ${totalBars} · ${arranger.tempoBpm} BPM`;

  // Beat LEDs
  const leds = $('beatLeds').querySelectorAll('.beat-led');
  leds.forEach((led, idx) => {
    led.classList.toggle('on', arranger.isPlaying && idx + 1 === arranger.currentBeat);
    led.classList.toggle('downbeat', idx === 0);
  });

  // Section buttons
  document.querySelectorAll('.sec-btn').forEach((btn) => {
    const sec = btn.dataset.sec;
    btn.disabled = !s.sections?.[sec];
    btn.classList.toggle('active', arranger.isPlaying && arranger.activeSection === sec);
    btn.classList.toggle('queued', arranger.queuedSection === sec);
  });
}

function renderStyChannels() {
  $('styChannelsGrid').innerHTML = STYLE_CHANNELS.map(
    (c) => `
    <div class="ch-strip" data-ch="${c.ch}">
      <div class="ch-strip-head">
        <span>${c.name}</span>
        <span class="ch-led" id="chLed-${c.ch}"></span>
      </div>
      <input type="range" min="0" max="127" value="${arranger.channelVolumes[c.ch]}" class="ch-vol" data-ch="${c.ch}" />
      <div class="ch-btns">
        <button class="btn btn-xs ch-mute ${arranger.channelMuted[c.ch] ? 'active-toggle' : ''}" data-ch="${c.ch}">M</button>
        <button class="btn btn-xs ch-solo ${arranger.channelSolo[c.ch] ? 'active-toggle' : ''}" data-ch="${c.ch}">S</button>
      </div>
    </div>`
  ).join('');

  $('styChannelsGrid').addEventListener('input', (e) => {
    if (e.target.classList.contains('ch-vol')) {
      arranger.setChannelVolume(parseInt(e.target.dataset.ch, 10), parseInt(e.target.value, 10));
    }
  });
  $('styChannelsGrid').addEventListener('click', (e) => {
    if (e.target.classList.contains('ch-mute')) {
      const ch = parseInt(e.target.dataset.ch, 10);
      arranger.setChannelMuted(ch, !arranger.channelMuted[ch]);
      renderStyChannels();
    } else if (e.target.classList.contains('ch-solo')) {
      const ch = parseInt(e.target.dataset.ch, 10);
      arranger.setChannelSolo(ch, !arranger.channelSolo[ch]);
      renderStyChannels();
    }
  });
}

function renderEqSliders() {
  const labels = ['60', '120', '250', '1k', '3k', '8k', '16k'];
  $('eqSliders').innerHTML = EQ_BANDS.map(
    (_, i) => `
    <div class="eq-band">
      <span class="db-read" id="eqVal-${i}">${dsp.eqGains[i]}</span>
      <input type="range" min="-12" max="12" step="0.5" value="${dsp.eqGains[i]}" data-band="${i}" class="eq-rng" />
      <span class="bus-name">${labels[i]}</span>
    </div>`
  ).join('');

  $('eqSliders').addEventListener('input', (e) => {
    if (!e.target.classList.contains('eq-rng')) return;
    const idx = parseInt(e.target.dataset.band, 10);
    const val = parseFloat(e.target.value);
    dsp.setEqBand(idx, val);
    $(`eqVal-${idx}`).textContent = val;
    $('selEqPreset').value = 'Custom';
  });
}

function renderSectionLevels() {
  $('sectionLevelGrid').innerHTML = SECTION_ORDER.map(
    (sec) => `
    <div class="sec-lvl-item">
      <span>${SECTION_LABELS[sec]} (<span id="secLvlTxt-${sec}">100</span>%)</span>
      <input type="range" min="0" max="150" value="100" data-sec="${sec}" class="sec-lvl-rng" />
    </div>`
  ).join('');

  $('sectionLevelGrid').addEventListener('input', (e) => {
    if (!e.target.classList.contains('sec-lvl-rng')) return;
    const sec = e.target.dataset.sec;
    const pct = parseInt(e.target.value, 10);
    arranger.setSectionLevel(sec, pct / 100);
    $(`secLvlTxt-${sec}`).textContent = pct;
  });
}

function renderCategoryFilter() {
  $('selFilterCat').innerHTML =
    `<option value="all">All genres</option>` +
    state.categories.map((c) => `<option value="${c}">${c}</option>`).join('');
}

function renderStyleList() {
  const q = $('inpSearchStyles').value.trim().toLowerCase();
  const kind = $('selFilterKind').value;
  const cat = $('selFilterCat').value;

  const filtered = state.styles.filter((s) => {
    if (q && !s.name.toLowerCase().includes(q)) return false;
    if (kind === 'sty' && s.kind !== 'sty') return false;
    if (kind === 'aus' && s.kind !== 'aus') return false;
    if (kind === 'fav' && !state.favourites.has(s.id)) return false;
    if (kind === 'recent' && !state.recentIds.includes(s.id)) return false;
    if (cat !== 'all' && s.category !== cat) return false;
    return true;
  });

  $('styleList').innerHTML = filtered.length
    ? filtered
        .map(
          (s) => `
      <div class="style-item ${s.id === state.selectedStyleId ? 'selected' : ''}" data-id="${s.id}">
        <div>
          <strong>${s.name}</strong>
          <span class="badge ${s.kind === 'sty' ? 'badge-mint' : 'badge-amber'}">${s.kind.toUpperCase()}</span>
          <div class="muted">${s.initialTempoBpm} BPM · ${s.category || 'General'}</div>
        </div>
        <div class="style-item-actions">
          <button class="btn btn-xs fav-btn" data-id="${s.id}">${state.favourites.has(s.id) ? '★' : '☆'}</button>
          ${s.isUser ? `<button class="btn btn-xs del-style-btn" data-id="${s.id}">✕</button>` : ''}
        </div>
      </div>`
        )
        .join('')
    : `<div class="muted">No matching styles. Import .sty or .aus files above.</div>`;
}

function renderPads() {
  $('lblPadBank').textContent = `BANK 0${multipads.bank + 1} / 08`;
  const grid = [];
  const mix = [];

  for (let i = 0; i < 8; i++) {
    const pad = multipads.getPad(i);
    const isActive = multipads.activePadIds.has(pad.id);
    const isQueued = multipads.queuedPadIds.has(pad.id);
    const isSelected = multipads.selectedPadIndex === i;

    grid.push(`
      <button class="pad-btn ${isActive ? 'active' : ''} ${isQueued ? 'queued' : ''} ${isSelected ? 'selected' : ''}" data-pad="${i}">
        <span>${pad.name}</span>
        <span class="muted">${pad.playback === 'loop' ? 'LOOP' : '1-SHOT'}</span>
      </button>
    `);

    mix.push(`
      <div class="ch-strip">
        <div class="ch-strip-head"><span>P${i + 1}</span></div>
        <input type="range" min="0" max="100" value="${Math.round(pad.volume * 100)}" class="pad-vol-rng" data-pad="${i}" />
        <div class="ch-btns">
          <button class="btn btn-xs pad-mute-btn ${pad.muted ? 'active-toggle' : ''}" data-pad="${i}">M</button>
          <button class="btn btn-xs pad-solo-btn ${pad.solo ? 'active-toggle' : ''}" data-pad="${i}">S</button>
        </div>
      </div>
    `);
  }

  $('padsGrid').innerHTML = grid.join('');
  $('padMixRow').innerHTML = mix.join('');
  syncPadEditorUI();
}

function syncPadEditorUI() {
  const pad = multipads.getPad(multipads.selectedPadIndex);
  if (!pad) return;
  $('lblEditPadName').textContent = `Pad ${multipads.selectedPadIndex + 1}: ${pad.name}`;
  $('selPadPlayback').value = pad.playback;
  $('selPadSync').value = pad.tempoSync;
  $('inpPadBpm').value = pad.sourceBpm;
  $('inpPadBars').value = pad.bars;
  $('inpPadOffset').value = pad.downbeatOffsetMs;
  drawPadWaveform(pad);
}

function drawPadWaveform(pad) {
  const canvas = $('padWaveformCanvas');
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#0b1018';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  if (!pad.audioBuffer) {
    ctx.fillStyle = '#5ee2bc';
    ctx.font = '11px sans-serif';
    ctx.fillText('Click pad to initialize procedural loop or load WAV/MP3', 12, 36);
    return;
  }

  const data = pad.audioBuffer.getChannelData(0);
  const step = Math.max(1, Math.floor(data.length / canvas.width));
  const mid = canvas.height / 2;
  ctx.strokeStyle = '#5ee2bc';
  ctx.beginPath();
  for (let x = 0; x < canvas.width; x++) {
    let min = 1, max = -1;
    const base = x * step;
    for (let i = 0; i < step; i++) {
      const v = data[base + i] || 0;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    ctx.moveTo(x, mid + min * mid);
    ctx.lineTo(x, mid + max * mid);
  }
  ctx.stroke();
}

function renderRegistrations() {
  $('lblRegBank').textContent = `BANK 0${state.regBank + 1} / 08`;
  $('btnRegMemory').classList.toggle('active-toggle', state.regMemoryArmed);
  const html = [];
  for (let i = 0; i < 8; i++) {
    const slotIdx = state.regBank * 8 + i;
    const occupied = !!state.registrations[slotIdx];
    const active = state.activeRegSlot === slotIdx;
    html.push(`<button class="reg-btn ${occupied ? 'occupied' : ''} ${active ? 'active' : ''}" data-slot="${i}">${i + 1}</button>`);
  }
  $('regGrid').innerHTML = html.join('');
}

function renderSetlist() {
  $('setlistItems').innerHTML = state.setlist.length
    ? state.setlist
        .map(
          (item, i) => `
      <div class="setlist-row ${i === state.setlistIdx ? 'active' : ''}" data-idx="${i}">
        <span>${i + 1}. ${item.name} (${item.bpm} BPM)</span>
        <button class="btn btn-xs del-setlist-btn" data-idx="${i}">✕</button>
      </div>`
        )
        .join('')
    : `<div class="muted">Add styles for bar-aligned live song switching.</div>`;
}

function renderMidiLearnGrid() {
  $('midiLearnGrid').innerHTML = MIDI_LEARN_TARGETS.map((t) => {
    const b = state.midiBindings[t.id];
    const label = b ? `${b.type.toUpperCase()} ${b.num}` : 'Unassigned';
    const isLearning = state.learningAction === t.id;
    return `
      <div class="midi-learn-item">
        <span>${t.label}</span>
        <button class="btn btn-xs midi-learn-btn ${isLearning ? 'active-toggle' : ''}" data-act="${t.id}">
          ${isLearning ? 'Press...' : label}
        </button>
      </div>`;
  }).join('');
}

// ---------- Event Bindings ----------
// Unlock Web Audio synchronously on first touch/pointer/key anywhere on mobile or desktop
const unlockOnFirstGesture = () => {
  dsp.unlockSync();
  ensureAusDemoLoaded();
  synth.init();
};
window.addEventListener('pointerdown', unlockOnFirstGesture, { once: true, capture: true });
window.addEventListener('touchstart', unlockOnFirstGesture, { once: true, capture: true });
window.addEventListener('keydown', unlockOnFirstGesture, { once: true, capture: true });

$('statusPill').addEventListener('click', async () => {
  await dsp.ensureInitialized();
  await ensureAusDemoLoaded();
  await synth.init();
});

$('outputModeSelect').addEventListener('change', (e) => {
  synth.outputMode = e.target.value;
});

$('btnPerfMode').addEventListener('click', () => {
  const isPerf = document.body.classList.toggle('performance');
  $('btnPerfMode').classList.toggle('active-toggle', isPerf);
  $('btnPerfMode').textContent = isPerf ? '✕ Exit Fullscreen' : 'Performance';
  if (isPerf) {
    $('keyboardDock').classList.remove('hidden');
  }
});

$('btnToggleKeyboard').addEventListener('click', () => {
  $('keyboardDock').classList.toggle('hidden');
});

// Keyboard controls
$('selRight1').addEventListener('change', (e) => keyboard.setRight1Voice(e.target.value));
$('selRight2').addEventListener('change', (e) => keyboard.setRight2Voice(e.target.value));
$('chkRight2').addEventListener('change', (e) => (keyboard.right2Enabled = e.target.checked));
$('chkSplit').addEventListener('change', (e) => {
  keyboard.splitEnabled = e.target.checked;
  keyboard._render();
});
$('btnOctDown').addEventListener('click', () => {
  keyboard.octaveShift = Math.max(-2, keyboard.octaveShift - 1);
  $('lblOctave').textContent = keyboard.octaveShift;
  keyboard._render();
});
$('btnOctUp').addEventListener('click', () => {
  keyboard.octaveShift = Math.min(2, keyboard.octaveShift + 1);
  $('lblOctave').textContent = keyboard.octaveShift;
  keyboard._render();
});
$('btnTransDown').addEventListener('click', () => {
  keyboard.transpose = Math.max(-12, keyboard.transpose - 1);
  $('lblTranspose').textContent = keyboard.transpose;
});
$('btnTransUp').addEventListener('click', () => {
  keyboard.transpose = Math.min(12, keyboard.transpose + 1);
  $('lblTranspose').textContent = keyboard.transpose;
});
$('btnSustain').addEventListener('click', () => keyboard.setSustain(!keyboard.sustain));
keyboard.onStateChange = () => $('btnSustain').classList.toggle('active-toggle', keyboard.sustain);
$('rngPitchBend').addEventListener('input', (e) => keyboard.setPitchBend(parseInt(e.target.value, 10)));
$('rngPitchBend').addEventListener('change', (e) => {
  e.target.value = 8192;
  keyboard.setPitchBend(8192);
});
$('rngMod').addEventListener('input', (e) => keyboard.setModulation(parseInt(e.target.value, 10)));

// Arranger Transport
$('btnStart').addEventListener('click', async () => {
  await dsp.ensureInitialized();
  await ensureAusDemoLoaded();
  if (arranger.isPlaying) arranger.stop();
  else arranger.start();
});
$('btnStop').addEventListener('click', () => arranger.stop());
$('btnFadeOut').addEventListener('click', () => arranger.fadeOut());
$('chkAutoFill').addEventListener('change', (e) => (arranger.autoFill = e.target.checked));

// Tempo
$('btnBpmMinus').addEventListener('click', () => arranger.setTempo(arranger.tempoBpm - 1));
$('btnBpmPlus').addEventListener('click', () => arranger.setTempo(arranger.tempoBpm + 1));
$('inpBpm').addEventListener('change', (e) => arranger.setTempo(parseInt(e.target.value, 10) || 120));
$('btnResetBpm').addEventListener('click', () => arranger.setTempo(arranger.style?.initialTempoBpm || 120));
$('btnTapTempo').addEventListener('click', () => {
  const now = performance.now();
  state.tapTimes = state.tapTimes.filter((t) => now - t < 2500);
  state.tapTimes.push(now);
  if (state.tapTimes.length >= 2) {
    let sum = 0;
    for (let i = 1; i < state.tapTimes.length; i++) sum += state.tapTimes[i] - state.tapTimes[i - 1];
    const avgMs = sum / (state.tapTimes.length - 1);
    arranger.setTempo(Math.round(60000 / avgMs));
  }
});
$('chkTempoLock').addEventListener('change', (e) => (arranger.tempoLock = e.target.checked));
$('selCountIn').addEventListener('change', (e) => (arranger.countInBars = parseInt(e.target.value, 10)));
$('selSwitchMode').addEventListener('change', (e) => (arranger.switchMode = e.target.value));
$('chkProtect').addEventListener('change', (e) => (arranger.protectIntroFill = e.target.checked));

// Library Import & Filtering
$('inpStyleFiles').addEventListener('change', async (e) => {
  const files = Array.from(e.target.files || []);
  for (const file of files) {
    try {
      const buf = await file.arrayBuffer();
      const lower = file.name.toLowerCase();
      const id = `user-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      if (lower.endsWith('.aus') || lower.endsWith('.wav') || lower.endsWith('.mp3')) {
        const ctx = await dsp.ensureInitialized();
        const parsed = await parseAusFile(buf, file.name, ctx);
        parsed.id = id;
        parsed.category = 'Kerwa';
        parsed.isUser = true;
        state.styles.unshift(parsed);
        await saveImportedStyle({
          id, kind: 'aus', name: parsed.name, fileName: file.name,
          category: 'Kerwa', bpm: parsed.initialTempoBpm, buffer: buf,
        });
      } else {
        const parsed = parseStyFile(buf, file.name);
        parsed.id = id;
        parsed.category = 'Western';
        parsed.isUser = true;
        state.styles.unshift(parsed);
        await saveImportedStyle({
          id, kind: 'sty', name: parsed.name, fileName: file.name,
          category: 'Western', bpm: parsed.initialTempoBpm, buffer: buf,
        });
      }
      await selectStyle(id);
    } catch (err) {
      alert(`Could not import ${file.name}: ${err.message}`);
    }
  }
  e.target.value = '';
});

$('inpSearchStyles').addEventListener('input', renderStyleList);
$('selFilterKind').addEventListener('change', renderStyleList);
$('selFilterCat').addEventListener('change', renderStyleList);

$('styleList').addEventListener('click', async (e) => {
  const favBtn = e.target.closest('.fav-btn');
  if (favBtn) {
    e.stopPropagation();
    const id = favBtn.dataset.id;
    if (state.favourites.has(id)) state.favourites.delete(id);
    else state.favourites.add(id);
    await saveWorkspaceState('favourites', Array.from(state.favourites));
    renderStyleList();
    return;
  }
  const delBtn = e.target.closest('.del-style-btn');
  if (delBtn) {
    e.stopPropagation();
    const id = delBtn.dataset.id;
    state.styles = state.styles.filter((s) => s.id !== id);
    await deleteImportedStyle(id);
    renderStyleList();
    return;
  }
  const item = e.target.closest('.style-item');
  if (item) {
    await dsp.ensureInitialized();
    await selectStyle(item.dataset.id);
  }
});

// Live Mixer
$('faderStyle').addEventListener('input', (e) => dsp.setBusVolume('style', e.target.value / 100));
$('faderPads').addEventListener('input', (e) => dsp.setBusVolume('pads', e.target.value / 100));
$('faderKeys').addEventListener('input', (e) => dsp.setBusVolume('keys', e.target.value / 100));
$('faderMaster').addEventListener('input', (e) => dsp.setBusVolume('master', e.target.value / 100));
$('muteStyle').addEventListener('click', () => {
  dsp.setBusMuted('style', !dsp.styleMuted);
  $('muteStyle').classList.toggle('active-toggle', dsp.styleMuted);
});
$('mutePads').addEventListener('click', () => {
  dsp.setBusMuted('pads', !dsp.padsMuted);
  $('mutePads').classList.toggle('active-toggle', dsp.padsMuted);
});
$('muteKeys').addEventListener('click', () => {
  dsp.setBusMuted('keys', !dsp.keysMuted);
  $('muteKeys').classList.toggle('active-toggle', dsp.keysMuted);
});
$('btnStopAllAudio').addEventListener('click', () => {
  arranger.stop();
  multipads.stopAll();
  synth.allNotesOff('keys');
});
$('chkAutoLevel').addEventListener('change', (e) => dsp.setAutoLevel(e.target.checked));
$('selVizQuality').addEventListener('change', (e) => (state.vizQuality = e.target.value));

// Multipads
$('btnPadBankPrev').addEventListener('click', () => {
  multipads.bank = (multipads.bank + 7) % 8;
  renderPads();
});
$('btnPadBankNext').addEventListener('click', () => {
  multipads.bank = (multipads.bank + 1) % 8;
  renderPads();
});
$('btnStopPads').addEventListener('click', () => multipads.stopAll());

$('padsGrid').addEventListener('click', (e) => {
  const btn = e.target.closest('.pad-btn');
  if (!btn) return;
  const idx = parseInt(btn.dataset.pad, 10);
  multipads.selectedPadIndex = idx;
  multipads.triggerPad(idx);
  renderPads();
});

$('padMixRow').addEventListener('input', (e) => {
  if (!e.target.classList.contains('pad-vol-rng')) return;
  multipads.setPadVolume(parseInt(e.target.dataset.pad, 10), parseInt(e.target.value, 10) / 100);
});
$('padMixRow').addEventListener('click', (e) => {
  if (e.target.classList.contains('pad-mute-btn')) {
    multipads.togglePadMute(parseInt(e.target.dataset.pad, 10));
  } else if (e.target.classList.contains('pad-solo-btn')) {
    multipads.togglePadSolo(parseInt(e.target.dataset.pad, 10));
  }
});

$('inpPadAudio').addEventListener('change', async (e) => {
  const f = e.target.files?.[0];
  if (f) await multipads.loadAudioFileToPad(multipads.selectedPadIndex, f);
  e.target.value = '';
});
$('btnTrimSilence').addEventListener('click', () => multipads.trimSilence(multipads.selectedPadIndex));
$('btnAnalyzeBpm').addEventListener('click', () => {
  const pad = multipads.getPad(multipads.selectedPadIndex);
  if (pad.audioBuffer) {
    pad.sourceBpm = multipads.analyzeBpm(pad.audioBuffer, pad.bars);
    syncPadEditorUI();
  }
});
$('selPadPlayback').addEventListener('change', (e) => {
  multipads.getPad(multipads.selectedPadIndex).playback = e.target.value;
  renderPads();
});
$('selPadSync').addEventListener('change', (e) => {
  multipads.getPad(multipads.selectedPadIndex).tempoSync = e.target.value;
});
$('inpPadBpm').addEventListener('change', (e) => {
  multipads.getPad(multipads.selectedPadIndex).sourceBpm = parseInt(e.target.value, 10) || 120;
});
$('inpPadBars').addEventListener('change', (e) => {
  multipads.getPad(multipads.selectedPadIndex).bars = parseInt(e.target.value, 10) || 1;
});
$('inpPadOffset').addEventListener('change', (e) => {
  multipads.getPad(multipads.selectedPadIndex).downbeatOffsetMs = parseInt(e.target.value, 10) || 0;
});

multipads.onStateChange = renderPads;

// Registrations
$('btnRegBankPrev').addEventListener('click', () => {
  state.regBank = (state.regBank + 7) % 8;
  renderRegistrations();
});
$('btnRegBankNext').addEventListener('click', () => {
  state.regBank = (state.regBank + 1) % 8;
  renderRegistrations();
});
$('btnRegMemory').addEventListener('click', () => {
  state.regMemoryArmed = !state.regMemoryArmed;
  renderRegistrations();
});
$('regGrid').addEventListener('click', async (e) => {
  const btn = e.target.closest('.reg-btn');
  if (!btn) return;
  const slotIdx = state.regBank * 8 + parseInt(btn.dataset.slot, 10);

  if (state.regMemoryArmed) {
    state.registrations[slotIdx] = {
      styleId: state.selectedStyleId,
      bpm: arranger.tempoBpm,
      section: arranger.activeSection,
      right1Voice: keyboard.right1Voice,
      right2Voice: keyboard.right2Voice,
      right2Enabled: keyboard.right2Enabled,
      eqGains: [...dsp.eqGains],
    };
    state.regMemoryArmed = false;
    state.activeRegSlot = slotIdx;
    await saveWorkspaceState('registrations', state.registrations);
    renderRegistrations();
  } else {
    const reg = state.registrations[slotIdx];
    if (!reg) return;
    state.activeRegSlot = slotIdx;
    if (reg.styleId && reg.styleId !== state.selectedStyleId) {
      await selectStyle(reg.styleId);
    }
    arranger.setTempo(reg.bpm);
    // Older registrations stored only a GM program number
    const voice1 = reg.right1Voice ?? String(reg.right1Prog);
    const voice2 = reg.right2Voice ?? String(reg.right2Prog);
    keyboard.setRight1Voice(voice1);
    keyboard.setRight2Voice(voice2);
    keyboard.right2Enabled = reg.right2Enabled;
    $('selRight1').value = voice1;
    $('selRight2').value = voice2;
    $('chkRight2').checked = reg.right2Enabled;
    if (Array.isArray(reg.eqGains)) {
      reg.eqGains.forEach((g, idx) => dsp.setEqBand(idx, g));
      renderEqSliders();
    }
    renderRegistrations();
  }
});

// Pro EQ & Dynamics
$('selEqPreset').addEventListener('change', (e) => {
  if (EQ_PRESETS[e.target.value]) {
    dsp.applyEqPreset(e.target.value);
    renderEqSliders();
  }
});
$('chkCompressor').addEventListener('change', (e) => dsp.setCompressorEnabled(e.target.checked));
$('btnResetEq').addEventListener('click', () => {
  $('selEqPreset').value = 'Flat';
  dsp.applyEqPreset('Flat');
  renderEqSliders();
});

// Live Setlist
$('btnAddSetlist').addEventListener('click', async () => {
  if (!arranger.style) return;
  state.setlist.push({
    id: state.selectedStyleId,
    name: arranger.style.name,
    bpm: arranger.tempoBpm,
  });
  await saveWorkspaceState('setlist', state.setlist);
  renderSetlist();
});
$('setlistItems').addEventListener('click', async (e) => {
  const del = e.target.closest('.del-setlist-btn');
  if (del) {
    e.stopPropagation();
    state.setlist.splice(parseInt(del.dataset.idx, 10), 1);
    await saveWorkspaceState('setlist', state.setlist);
    renderSetlist();
    return;
  }
  const row = e.target.closest('.setlist-row');
  if (row) {
    const idx = parseInt(row.dataset.idx, 10);
    await jumpSetlist(idx);
  }
});
$('btnSetlistPrev').addEventListener('click', () => {
  if (state.setlist.length) jumpSetlist((state.setlistIdx - 1 + state.setlist.length) % state.setlist.length);
});
$('btnSetlistNext').addEventListener('click', () => {
  if (state.setlist.length) jumpSetlist((state.setlistIdx + 1) % state.setlist.length);
});

async function jumpSetlist(idx) {
  const item = state.setlist[idx];
  if (!item) return;
  state.setlistIdx = idx;
  const targetStyle = state.styles.find((s) => s.id === item.id);
  if (targetStyle) {
    arranger.queueStyleSwitch(targetStyle, $('chkKeepBpm').checked);
  }
  renderSetlist();
}

// Settings Dialog & MIDI Learn
$('btnSettings').addEventListener('click', () => $('settingsDialog').showModal());
$('btnMidiStatus').addEventListener('click', () => $('settingsDialog').showModal());
$('btnCloseSettings').addEventListener('click', () => {
  state.learningAction = null;
  $('settingsDialog').close();
});
$('btnRefreshMidi').addEventListener('click', () => synth.initWebMidi());
$('selMidiIn').addEventListener('change', (e) => (synth.selectedMidiInId = e.target.value || null));
$('selMidiOut').addEventListener('change', (e) => (synth.selectedMidiOutId = e.target.value || null));

$('midiLearnGrid').addEventListener('click', (e) => {
  const btn = e.target.closest('.midi-learn-btn');
  if (!btn) return;
  const act = btn.dataset.act;
  state.learningAction = state.learningAction === act ? null : act;
  renderMidiLearnGrid();
});

$('btnAddCategory').addEventListener('click', async () => {
  const val = $('inpNewCategory').value.trim();
  if (val && !state.categories.includes(val)) {
    state.categories.push(val);
    await saveWorkspaceState('categories', state.categories);
    renderCategoryFilter();
    $('inpNewCategory').value = '';
  }
});

$('btnExportBackup').addEventListener('click', () => {
  const payload = {
    categories: state.categories,
    favourites: Array.from(state.favourites),
    registrations: state.registrations,
    setlist: state.setlist,
    midiBindings: state.midiBindings,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `sx-styleflow-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
});

$('inpImportBackup').addEventListener('change', async (e) => {
  const f = e.target.files?.[0];
  if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    if (Array.isArray(data.categories)) state.categories = data.categories;
    if (Array.isArray(data.favourites)) state.favourites = new Set(data.favourites);
    if (Array.isArray(data.registrations)) state.registrations = data.registrations;
    if (Array.isArray(data.setlist)) state.setlist = data.setlist;
    if (data.midiBindings) state.midiBindings = data.midiBindings;
    await saveWorkspaceState('categories', state.categories);
    await saveWorkspaceState('favourites', Array.from(state.favourites));
    await saveWorkspaceState('registrations', state.registrations);
    await saveWorkspaceState('setlist', state.setlist);
    await saveWorkspaceState('midiBindings', state.midiBindings);
    renderCategoryFilter();
    renderStyleList();
    renderRegistrations();
    renderSetlist();
    renderMidiLearnGrid();
  } catch {
    alert('Invalid backup JSON file.');
  }
});

// Web MIDI Input Handler (Playable Keyboard + MIDI Learn Actions)
synth.onMidiStateChange = ({ inputs, outputs }) => {
  $('midiStateLabel').textContent = inputs.length || outputs.length ? `${inputs.length} In / ${outputs.length} Out` : 'Ready';
  $('selMidiIn').innerHTML = `<option value="">All Inputs</option>` + inputs.map((p) => `<option value="${p.id}">${p.name}</option>`).join('');
  $('selMidiOut').innerHTML = outputs.map((p) => `<option value="${p.id}">${p.name}</option>`).join('');
};

synth.onMidiInputMessage = (data) => {
  if (!data || data.length < 2) return;
  const status = data[0];
  const cmd = status & 0xF0;
  const ch = status & 0x0F;
  const d1 = data[1];
  const d2 = data[2] ?? 0;

  // MIDI Learn capture
  if (state.learningAction && ((cmd === 0x90 && d2 > 0) || cmd === 0xB0)) {
    state.midiBindings[state.learningAction] = {
      type: cmd === 0x90 ? 'note' : 'cc',
      ch,
      num: d1,
    };
    state.learningAction = null;
    saveWorkspaceState('midiBindings', state.midiBindings);
    renderMidiLearnGrid();
    return;
  }

  // Check mapped control actions
  if ((cmd === 0x90 && d2 > 0) || (cmd === 0xB0 && d2 >= 64)) {
    const type = cmd === 0x90 ? 'note' : 'cc';
    for (const [act, b] of Object.entries(state.midiBindings)) {
      if (b.type === type && b.num === d1) {
        triggerMappedAction(act);
        return;
      }
    }
  }

  // Otherwise route to playable keyboard
  if (cmd === 0x90 && d2 > 0) keyboard.pressNote(d1, d2);
  else if (cmd === 0x80 || (cmd === 0x90 && d2 === 0)) keyboard.releaseNote(d1);
  else if (cmd === 0xE0) keyboard.setPitchBend(d1 | (d2 << 7));
  else if (cmd === 0xB0 && d1 === 1) keyboard.setModulation(d2);
  else if (cmd === 0xB0 && d1 === 64) keyboard.setSustain(d2 >= 64);
};

function triggerMappedAction(act) {
  if (act === 'start') $('btnStart').click();
  else if (act === 'stop') arranger.stop();
  else if (act === 'fade') arranger.fadeOut();
  else if (act === 'tempoMinus') arranger.setTempo(arranger.tempoBpm - 1);
  else if (act === 'tempoPlus') arranger.setTempo(arranger.tempoBpm + 1);
  else if (act === 'tapTempo') $('btnTapTempo').click();
  else if (act === 'stopPads') multipads.stopAll();
  else if (act.startsWith('sec:')) arranger.requestSection(act.slice(4));
  else if (act.startsWith('pad:')) multipads.triggerPad(parseInt(act.slice(4), 10));
  else if (act.startsWith('reg:')) {
    const idx = parseInt(act.slice(4), 10);
    document.querySelector(`.reg-btn[data-slot="${idx}"]`)?.click();
  }
}

arranger.onStateChange = updateStyleUI;
arranger.onBarBeat = (_, __, isDownbeat) => multipads.onArrangerBeat(isDownbeat);

// ---------- Live Metering & Spectrum + EQ Loop ----------
const fftFreqs = new Float32Array(256);
for (let i = 0; i < fftFreqs.length; i++) {
  fftFreqs[i] = 20 * Math.pow(1000, i / (fftFreqs.length - 1));
}
let fftData = new Uint8Array(1024);

function dbToPct(db) {
  return Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
}

function meterLoop() {
  const m = dsp.getMeterSnapshot();
  $('meterStyle').style.height = `${dbToPct(m.styleDb)}%`;
  $('meterPads').style.height = `${dbToPct(m.padsDb)}%`;
  $('meterKeys').style.height = `${dbToPct(m.keysDb)}%`;
  $('meterMasterL').style.height = `${dbToPct(m.masterL)}%`;
  $('meterMasterR').style.height = `${dbToPct(m.masterR)}%`;

  $('dbStyle').textContent = `${m.styleDb.toFixed(0)} dB`;
  $('dbPads').textContent = `${m.padsDb.toFixed(0)} dB`;
  $('dbKeys').textContent = `${m.keysDb.toFixed(0)} dB`;
  $('dbMaster').textContent = `${Math.max(m.masterL, m.masterR).toFixed(0)} dB`;
  $('lblCompGr').textContent = m.compGr.toFixed(1);
  $('lblLimGr').textContent = m.limiterGr.toFixed(1);

  for (const c of STYLE_CHANNELS) {
    const led = $(`chLed-${c.ch}`);
    if (led) led.classList.toggle('on', arranger.channelActivity[c.ch] > 0.15);
  }

  drawSpectrumAndEq();
  requestAnimationFrame(meterLoop);
}

function drawSpectrumAndEq() {
  const canvas = $('spectrumCanvas');
  if (!canvas || document.body.classList.contains('performance')) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;

  ctx.fillStyle = '#0b1018';
  ctx.fillRect(0, 0, w, h);

  // FFT Spectrum
  if (dsp.fftAnalyser) {
    if (fftData.length !== dsp.fftAnalyser.frequencyBinCount) {
      fftData = new Uint8Array(dsp.fftAnalyser.frequencyBinCount);
    }
    dsp.fftAnalyser.getByteFrequencyData(fftData);
    const bars = state.vizQuality === 'eco' ? 32 : state.vizQuality === 'studio' ? 96 : 64;
    const barW = w / bars;
    ctx.fillStyle = 'rgba(94, 226, 188, 0.35)';
    for (let i = 0; i < bars; i++) {
      const bin = Math.min(fftData.length - 1, Math.floor(Math.pow(i / bars, 1.8) * fftData.length * 0.65));
      const v = fftData[bin] / 255;
      ctx.fillRect(i * barW, h - v * h, barW - 1, v * h);
    }
  }

  // EQ Response Curve
  const eqMag = dsp.getEqResponseCurve(fftFreqs);
  ctx.strokeStyle = '#ffcb77';
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (let i = 0; i < fftFreqs.length; i++) {
    const x = (i / (fftFreqs.length - 1)) * w;
    const db = 20 * Math.log10(Math.max(0.01, eqMag[i]));
    const y = h / 2 - (db / 14) * (h / 2);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
}

bootstrap();
