const workspaceKey = 'active';

function openWorkspace() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('inkwell-workspace', 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('workspace');
      db.createObjectStore('images');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function loadWorkspace() {
  const db = await openWorkspace();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['workspace', 'images'], 'readonly');
    const request = tx.objectStore('workspace').get(workspaceKey);
    const blobs = new Map();
    request.onsuccess = () => {
      for (const key of request.result?.images || []) {
        const image = tx.objectStore('images').get(key);
        image.onsuccess = () => {
          if (image.result instanceof Blob) blobs.set(key, image.result);
        };
      }
    };
    tx.oncomplete = () => {
      db.close();
      const record = request.result;
      if (record && blobs.size !== record.images.length) reject(new Error('Saved workspace data is incomplete.'));
      else resolve({record, blobs});
    };
    tx.onabort = () => {db.close(); reject(tx.error);};
  });
}

export async function saveWorkspace(snapshot, revision) {
  const db = await openWorkspace();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['workspace', 'images'], 'readwrite', {durability: 'strict'});
    const workspace = tx.objectStore('workspace');
    const images = tx.objectStore('images');
    const request = workspace.get(workspaceKey);
    const next = crypto.randomUUID();
    let conflict = false;
    request.onsuccess = () => {
      const current = request.result;
      if ((current?.revision ?? null) !== revision) {
        conflict = true;
        tx.abort();
        return;
      }
      const existing = new Set(current?.images || []);
      for (const [key, blob] of snapshot.blobs) {
        if (!existing.has(key)) images.put(blob, key);
        existing.delete(key);
      }
      for (const key of existing) images.delete(key);
      workspace.put({...snapshot.project, images: [...snapshot.blobs.keys()], revision: next}, workspaceKey);
    };
    tx.oncomplete = () => {db.close(); resolve(next);};
    tx.onabort = () => {
      db.close();
      const error = conflict ? new Error('Another tab has saved this workspace. Export your project to keep your changes.') : tx.error;
      reject(error);
    };
  });
}

export function hostedWorkspace(projectId) {
  const url = '/api/projects/' + projectId;
  const knownImages = new Set();
  const imageURL = key => url + '/images/' + key;

  async function check(response) {
    if (response.ok) return response;
    const result = await response.json().catch(() => null);
    throw new Error(result?.error || 'Could not connect to project storage.');
  }

  async function batches(entries, action) {
    for (let start = 0; start < entries.length; start += 4) {
      await Promise.all(entries.slice(start, start + 4).map(action));
    }
  }

  async function stageImage(key, blob, signal) {
    await check(await fetch(imageURL(key), {method: 'PUT', body: blob, signal}));
    knownImages.add(key);
    return imageURL(key);
  }

  return {
    async load() {
      const {record} = await (await check(await fetch(url, {cache: 'no-store'}))).json();
      const blobs = new Map((record?.images || []).map(key => [key, imageURL(key)]));
      for (const key of blobs.keys()) knownImages.add(key);
      return {record, blobs};
    },
    stageImage,
    async discardImages(keys) {
      await check(await fetch(url + '/images', {method: 'DELETE', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(keys)}));
      for (const key of keys) knownImages.delete(key);
    },
    async save(snapshot, revision) {
      const missing = [...snapshot.blobs].filter(([key]) => !knownImages.has(key));
      await batches(missing, ([key, blob]) => stageImage(key, blob));
      const response = await check(await fetch(url, {
        method: 'PUT',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({project: snapshot.project, images: [...snapshot.blobs.keys()], revision}),
      }));
      return (await response.json()).revision;
    },
  };
}
