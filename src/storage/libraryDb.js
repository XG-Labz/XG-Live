/**
 * IndexedDB + LocalStorage Persistence for:
 * - Imported .sty & .aus files (raw ArrayBuffers + metadata)
 * - Categories, Favourites, Recently Played
 * - 64 Registration Memories (8 banks × 8 slots)
 * - Live Setlist
 * - MIDI Learn bindings & Full Workspace JSON Backup/Restore
 */
const DB_NAME = 'sx-styleflow-db';
const DB_VERSION = 1;
const STORE_STYLES = 'styles';
const STORE_STATE = 'appState';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_STYLES)) {
        db.createObjectStore(STORE_STYLES, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_STATE)) {
        db.createObjectStore(STORE_STATE, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveImportedStyle(record) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_STYLES, 'readwrite');
    tx.objectStore(STORE_STYLES).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getAllImportedStyles() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_STYLES, 'readonly');
    const req = tx.objectStore(STORE_STYLES).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

export async function deleteImportedStyle(id) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_STYLES, 'readwrite');
    tx.objectStore(STORE_STYLES).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveWorkspaceState(key, value) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_STATE, 'readwrite');
    tx.objectStore(STORE_STATE).put({ key, value });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadWorkspaceState(key, fallback = null) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_STATE, 'readonly');
    const req = tx.objectStore(STORE_STATE).get(key);
    req.onsuccess = () => resolve(req.result ? req.result.value : fallback);
    req.onerror = () => reject(req.error);
  });
}

/** Imported SoundFonts: a small index plus one record per binary. */
const SF2_INDEX_KEY = 'soundModels';
const sf2Key = (id) => `soundModel:${id}`;

export async function listSoundModels() {
  return (await loadWorkspaceState(SF2_INDEX_KEY, [])) || [];
}

export async function getSoundModelBuffer(id) {
  return loadWorkspaceState(sf2Key(id));
}

export async function saveSoundModel(model, buffer) {
  await saveWorkspaceState(sf2Key(model.id), buffer);
  await saveWorkspaceState(SF2_INDEX_KEY, [...(await listSoundModels()), model]);
}

export async function deleteSoundModel(id) {
  const remaining = (await listSoundModels()).filter((m) => m.id !== id);
  await saveWorkspaceState(SF2_INDEX_KEY, remaining);
  await saveWorkspaceState(sf2Key(id), null);
}
