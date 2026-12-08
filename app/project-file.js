export const largeProjectSize = 32 * 1024 * 1024;
const invalidJSON = 'Could not read the JSON. Download the project again and open the complete file.';

function validateProject(project) {
  if (!Array.isArray(project?.pages)) {
    if (Array.isArray(project) || Array.isArray(project?.sentences) || Array.isArray(project?.translations)) {
      throw new Error('Use Import Translations to open a JSON file containing translation lines.');
    }
    throw new Error('Choose an .inkwell.json file downloaded with Save project.');
  }
  if (project.version !== 1) throw new Error('This Inkwell project version is unsupported.');
  return project;
}

export async function readProjectFile(file) {
  let project;
  try {
    project = JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
  } catch {
    throw new Error(invalidJSON);
  }
  return validateProject(project);
}

export async function streamProjectFile(file, readPage, signal, report) {
  const {JSONParser} = await import('@streamparser/json');
  const fields = ['version', 'title', 'style', 'fonts', 'translations', 'pages'];
  const parser = new JSONParser({paths: [...fields.map(field => '$.' + field), '$.pages.*'],
    keepStack: false, stringBufferSize: 64 * 1024});
  const project = {};
  const pages = [];
  const pending = [];
  parser.onValue = ({value, key, parent, stack}) => {
    if (stack.length === 2 && Array.isArray(parent)) {
      pending.push(value);
      // Retain the array's order, but release each completed page from the parser.
      delete parent[key];
    } else if (stack.length === 1) {
      project[key] = key === 'pages' && Array.isArray(value) ? [] : value;
    }
  };

  const prefix = new Uint8Array(await file.slice(0, 3).arrayBuffer());
  let consumed = prefix[0] === 239 && prefix[1] === 187 && prefix[2] === 191 ? 3 : 0;
  const reader = file.slice(consumed).stream().getReader();
  try {
    while (true) {
      signal.throwIfAborted();
      const {value, done} = await reader.read();
      try {
        if (!done) parser.write(value);
        else if (!parser.isEnded) parser.end();
      } catch {
        throw new Error(invalidJSON);
      }
      if (project.version !== undefined && project.version !== 1) {
        throw new Error('This Inkwell project version is unsupported.');
      }
      for (const entry of pending) pages.push(await readPage(entry, pages.length));
      pending.length = 0;
      if (done) break;
      consumed += value.byteLength;
      report(consumed / file.size);
    }
    validateProject(project);
    return {...project, pages};
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function decodeBytes(payload, base64) {
  if (base64) {
    const encoded = payload.includes('%') ? decodeURIComponent(payload) : payload;
    if (Uint8Array.fromBase64) return Uint8Array.fromBase64(encoded);
    const binary = atob(encoded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }
  const source = new TextEncoder().encode(payload);
  const bytes = new Uint8Array(source.length);
  let offset = 0;
  for (let i = 0; i < source.length; i++) {
    if (source[i] === 37 && i + 2 < source.length) {
      const pair = String.fromCharCode(source[i + 1], source[i + 2]);
      if (/^[0-9a-f]{2}$/i.test(pair)) {
        bytes[offset++] = Number.parseInt(pair, 16);
        i += 2;
        continue;
      }
    }
    bytes[offset++] = source[i];
  }
  return bytes.subarray(0, offset);
}

function imageType(bytes) {
  const signature = String.fromCharCode(...bytes.subarray(0, 16));
  if (signature.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (signature.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (/^GIF8[79]a/.test(signature)) return 'image/gif';
  if (/^RIFF.{4}WEBP/s.test(signature)) return 'image/webp';
  if (signature.startsWith('BM')) return 'image/bmp';
  if (/^.{4}ftypavi[fs]/s.test(signature)) return 'image/avif';
  if (/<svg[\s>]/i.test(new TextDecoder().decode(bytes.subarray(0, 512)))) return 'image/svg+xml';
  return '';
}

const aliases = {'image/jpg': 'image/jpeg', 'image/x-png': 'image/png'};
const embeddedImage = /^data:(image\/[a-z0-9.+-]+|application\/octet-stream)?(?:;[^,]*)?,/i;

export function readProjectImage(value, label) {
  const header = typeof value === 'string' ? embeddedImage.exec(value) : null;
  if (!header) throw new Error(`${label} has no embedded image.`);
  const declared = header[1]?.toLowerCase();
  try {
    const bytes = decodeBytes(value.slice(header[0].length), /;base64,$/i.test(header[0]));
    const type = imageType(bytes) || aliases[declared] || (declared?.startsWith('image/') && declared);
    if (!type || !bytes.length) throw new Error();
    return new Blob([bytes], {type});
  } catch {
    throw new Error(`${label} has an unreadable embedded image.`);
  }
}
