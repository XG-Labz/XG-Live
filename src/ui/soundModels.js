import {
  deleteSoundModel,
  getSoundModelBuffer,
  listSoundModels,
  loadWorkspaceState,
  saveSoundModel,
  saveWorkspaceState,
} from '../storage/libraryDb.js';

const ACTIVE_KEY = 'activeSoundModel';
export const BUILT_IN_MODEL = 'builtin';

/**
 * SoundFont model picker: the built-in set plus any imported .sf2/.sf3 files,
 * remembered across reloads.
 * @param {{ synth: object, onChange: (presets: Array<{program: number, name: string}>|null) => void }} options
 */
export function createSoundModelPicker({ synth, onChange }) {
  const select = document.getElementById('selSoundModel');
  const removeButton = document.getElementById('btnRemoveSf2');
  let models = [];
  let activeId = BUILT_IN_MODEL;

  const render = () => {
    const options = [{ id: BUILT_IN_MODEL, name: 'Built-in (TimGM + HD)' }, ...models];
    select.replaceChildren(...options.map((m) => new Option(m.name, m.id)));
    select.value = activeId;
    removeButton.disabled = activeId === BUILT_IN_MODEL;
  };

  const presetsFor = (id) => models.find((m) => m.id === id)?.presets ?? null;

  const activate = async (id) => {
    const buffer = id === BUILT_IN_MODEL ? null : await getSoundModelBuffer(id);
    if (id !== BUILT_IN_MODEL && !buffer) throw new Error('Saved SoundFont is missing');
    if (!(await synth.setSoundModel(buffer))) throw new Error('SoundFont could not be loaded');
    activeId = id;
    await saveWorkspaceState(ACTIVE_KEY, id);
    render();
    onChange(presetsFor(id));
  };

  const run = async (task) => {
    select.disabled = true;
    try {
      await task();
    } catch (err) {
      console.error('SoundFont model error:', err);
      alert(err.message);
      render();
    } finally {
      select.disabled = false;
    }
  };

  select.addEventListener('change', () => run(() => activate(select.value)));

  document.getElementById('inpCustomSf2').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await run(async () => {
      const buffer = await file.arrayBuffer();
      // Loading first validates the file before it is stored
      if (!(await synth.setSoundModel(buffer.slice(0)))) throw new Error(`Could not load ${file.name}`);
      const model = {
        id: `sf2-${Date.now()}`,
        name: file.name,
        presets: await synth.listBankPresets(),
      };
      await saveSoundModel(model, buffer);
      models = [...models, model];
      activeId = model.id;
      await saveWorkspaceState(ACTIVE_KEY, model.id);
      render();
      onChange(model.presets);
    });
  });

  removeButton.addEventListener('click', () => run(async () => {
    const id = activeId;
    if (id === BUILT_IN_MODEL) return;
    await activate(BUILT_IN_MODEL);
    await deleteSoundModel(id);
    models = models.filter((m) => m.id !== id);
    render();
  }));

  return {
    /** Restores the saved choice; the SoundFont itself loads when audio starts. */
    async restore() {
      models = await listSoundModels();
      const saved = await loadWorkspaceState(ACTIVE_KEY, BUILT_IN_MODEL);
      activeId = models.some((m) => m.id === saved) ? saved : BUILT_IN_MODEL;
      synth.getStartupModel = async () =>
        (activeId === BUILT_IN_MODEL ? null : getSoundModelBuffer(activeId));
      render();
      onChange(presetsFor(activeId));
    },
  };
}
