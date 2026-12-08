import JSZip from 'jszip';
import {readData, registerFont} from './editor-utils';

const fontExtension = /\.(ttf|otf|woff2?)$/i;

function library(mode, callback, scope) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(scope ? 'inkwell-font-library-' + scope : 'inkwell-font-library', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('fonts', {keyPath: 'family'});
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction('fonts', mode);
      const result = callback(transaction.objectStore('fonts'));
      transaction.oncomplete = () => {db.close(); resolve(result?.result);};
      transaction.onabort = () => {db.close(); reject(transaction.error);};
    };
  });
}

export const storedFonts = scope => library('readonly', store => store.getAll(), scope);
export const rememberFonts = (fonts, scope) => library('readwrite', store => {
  for (const font of fonts) store.put(font);
}, scope);
export async function removeStoredFont(family, scope) {
  await library('readwrite', store => store.delete(family), scope);
  for (const face of document.fonts) {
    if (face.family === family) document.fonts.delete(face);
  }
}
export const mergeFonts = (first, second) => Array.from(new Map(
  [...first, ...second].map(font => [font.family, font])
).values());

export async function fontEntries(files) {
  const entries = [];
  for (const file of files) {
    if (fontExtension.test(file.name)) {
      entries.push({name: file.name, read: () => Promise.resolve(file)});
    } else if (/\.zip$/i.test(file.name)) {
      const zip = await JSZip.loadAsync(await file.arrayBuffer());
      for (const entry of Object.values(zip.files)) {
        if (!entry.dir && fontExtension.test(entry.name) && !entry.name.split('/').some(part => part.startsWith('.') || part === '__MACOSX')) {
          entries.push({name: entry.name.split('/').at(-1), read: () => entry.async('blob')});
        }
      }
    }
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name, undefined, {numeric: true}));
}

export async function installFont(entry, known) {
  const blob = await entry.read();
  const hash = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  const fingerprint = Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, '0')).join('');
  const family = 'Imported ' + fingerprint;
  if (known.has(family)) return known.get(family);
  const font = {family, label: entry.name.replace(fontExtension, ''), data: await readData(blob)};
  await registerFont(font);
  known.set(family, font);
  return font;
}
