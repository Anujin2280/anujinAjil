import {randomUUID} from 'node:crypto';
import {access, mkdir, readFile, readdir, rename, rm, stat, writeFile} from 'node:fs/promises';
import {createReadStream, createWriteStream} from 'node:fs';
import {join, resolve} from 'node:path';
import {Readable, Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';

export const isProjectId = id => typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif', 'image/bmp',
  'image/x-ms-bmp', 'image/svg+xml', 'application/octet-stream']);
const maxAssetSize = 256 * 1024 * 1024;
const maxRecordSize = 32 * 1024 * 1024;
const writes = new Map();
const opening = globalThis[Symbol.for('inkwell.openingWorkspace')] ??= new Map();

export class ProjectError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function ownerPath(owner) {
  return resolve(process.env.INKWELL_DATA_DIR, 'projects', owner);
}

function projectPath(owner, id) {
  if (!isProjectId(id)) throw new ProjectError(404, 'Project not found.');
  return join(ownerPath(owner), id);
}

async function readMetadata(path) {
  try {
    return JSON.parse(await readFile(join(path, 'project.json'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') throw new ProjectError(404, 'Project not found.');
    throw error;
  }
}

async function writeMetadata(path, metadata) {
  const temporary = join(path, randomUUID() + '.tmp');
  try {
    await writeFile(temporary, JSON.stringify(metadata), {flag: 'wx', mode: 0o600});
    await rename(temporary, join(path, 'project.json'));
  } finally {
    await rm(temporary, {force: true});
  }
}

export async function createProject(owner) {
  const id = randomUUID();
  const path = projectPath(owner, id);
  await mkdir(join(path, 'images'), {recursive: true, mode: 0o700});
  await writeMetadata(path, {id, title: 'Untitled project', updatedAt: new Date().toISOString(), record: null});
  return id;
}

export async function listProjects(owner) {
  const root = ownerPath(owner);
  let entries;
  try {
    entries = await readdir(root, {withFileTypes: true});
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const projects = await Promise.all(entries.filter(entry => entry.isDirectory() && isProjectId(entry.name))
    .map(async entry => {
      try {
        const {id, title, updatedAt} = await readMetadata(projectPath(owner, entry.name));
        return {id, title, updatedAt};
      } catch (error) {
        // A project can appear in the directory before its initial record is committed.
        if (error.status === 404) return null;
        throw error;
      }
    }));
  return projects.filter(Boolean).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function openWorkspace(owner) {
  const pending = opening.get(owner);
  if (pending) return pending;
  const task = listProjects(owner).then(([latest]) => latest?.id ?? createProject(owner));
  opening.set(owner, task);
  try {
    return await task;
  } finally {
    opening.delete(owner);
  }
}

export async function loadProject(owner, id) {
  return readMetadata(projectPath(owner, id));
}

function assertRecord(project, images) {
  if (!Array.isArray(images) || images.length > 20000 || !images.every(isProjectId) ||
      !project || typeof project.title !== 'string' || !Array.isArray(project.pages) ||
      !Array.isArray(project.fonts)) {
    throw new ProjectError(422, 'Invalid project data.');
  }
  const keys = new Set(images);
  const imageRef = value => typeof value === 'string' && (keys.has(value) || /^data:image\//i.test(value));
  if (project.pages.some(page => !page || !imageRef(page.src) ||
      (page.original != null && !imageRef(page.original)) || typeof page.name !== 'string' ||
      !Number.isFinite(page.width) || page.width <= 0 || !Number.isFinite(page.height) || page.height <= 0 ||
      !Array.isArray(page.regions) || (page.stickers != null && (
        !Array.isArray(page.stickers) || page.stickers.some(sticker => !sticker || !imageRef(sticker.src)))))) {
    throw new ProjectError(422, 'Invalid project pages.');
  }
  return keys;
}

export async function readProjectUpdate(request) {
  const parts = [];
  let bytes = 0;
  for await (const chunk of request.body || []) {
    bytes += chunk.byteLength;
    if (bytes > maxRecordSize) throw new ProjectError(413, 'Project details are too large.');
    parts.push(Buffer.from(chunk));
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch {
    throw new ProjectError(422, 'Invalid project data.');
  }
}

async function writeProject(path, write) {
  const previous = writes.get(path);
  const task = (previous || Promise.resolve()).catch(() => {}).then(write);
  writes.set(path, task);
  try {
    return await task;
  } finally {
    if (writes.get(path) === task) writes.delete(path);
  }
}

export async function saveProjectRecord(owner, id, update) {
  const {project, images, revision} = update || {};
  const keys = assertRecord(project, images);
  const path = projectPath(owner, id);
  return writeProject(path, async () => {
    const metadata = await readMetadata(path);
    if ((metadata.record?.revision ?? null) !== revision) {
      throw new ProjectError(409, 'This project changed on another device. Download a copy before reloading to keep your edits.');
    }
    const saved = new Set(metadata.record?.images || []);
    for (const key of keys) {
      if (saved.has(key)) continue;
      try {
        await stat(join(path, 'images', key, 'body'));
      } catch (error) {
        if (error.code === 'ENOENT') throw new ProjectError(422, 'A project image has not finished uploading.');
        throw error;
      }
    }
    const nextRevision = randomUUID();
    const record = {...project, title: project.title.slice(0, 200), images: [...keys], revision: nextRevision};
    await writeMetadata(path, {...metadata, title: record.title || 'Untitled project',
      updatedAt: new Date().toISOString(), record});
    return nextRevision;
  });
}

export async function discardProjectImages(owner, id, images) {
  if (!Array.isArray(images) || images.length > 20_000 || !images.every(isProjectId)) {
    throw new ProjectError(422, 'Invalid project images.');
  }
  const path = projectPath(owner, id);
  return writeProject(path, async () => {
    const metadata = await readMetadata(path);
    const saved = new Set(metadata.record?.images || []);
    for (const key of images) {
      if (!saved.has(key)) await rm(join(path, 'images', key), {recursive: true, force: true});
    }
  });
}

async function imagePath(owner, projectId, imageId) {
  const path = projectPath(owner, projectId);
  if (!isProjectId(imageId)) throw new ProjectError(404, 'Image not found.');
  try {
    await access(join(path, 'project.json'));
  } catch (error) {
    if (error.code === 'ENOENT') throw new ProjectError(404, 'Project not found.');
    throw error;
  }
  return join(path, 'images', imageId);
}

export async function saveProjectImage(owner, projectId, imageId, request) {
  const target = await imagePath(owner, projectId, imageId);
  let exists = true;
  try { await stat(join(target, 'body')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    exists = false;
  }
  if (exists) return;
  if (!request.body) throw new ProjectError(422, 'Image data is missing.');
  const type = request.headers.get('content-type') || 'application/octet-stream';
  if (!imageTypes.has(type)) throw new ProjectError(415, 'Unsupported image format.');
  if (Number(request.headers.get('content-length')) > maxAssetSize) {
    throw new ProjectError(413, 'Image exceeds 256 MiB.');
  }
  const temporary = target + '-' + randomUUID();
  await mkdir(temporary, {mode: 0o700});
  try {
    let bytes = 0;
    const limit = new Transform({transform(chunk, _, callback) {
      bytes += chunk.length;
      if (bytes > maxAssetSize) callback(new ProjectError(413, 'Image exceeds 256 MiB.'));
      else callback(null, chunk);
    }});
    await pipeline(Readable.fromWeb(request.body), limit, createWriteStream(join(temporary, 'body'), {mode: 0o600}));
    if (!bytes) throw new ProjectError(422, 'Image data is empty.');
    await writeFile(join(temporary, 'type'), type, {mode: 0o600});
    await rename(temporary, target);
  } catch (error) {
    if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error;
  } finally {
    await rm(temporary, {recursive: true, force: true});
  }
}

export async function loadProjectImage(owner, projectId, imageId) {
  const path = await imagePath(owner, projectId, imageId);
  try {
    const [type, file] = await Promise.all([readFile(join(path, 'type'), 'utf8'), stat(join(path, 'body'))]);
    return {type, size: file.size, stream: Readable.toWeb(createReadStream(join(path, 'body')))};
  } catch (error) {
    if (error.code === 'ENOENT') throw new ProjectError(404, 'Image not found.');
    throw error;
  }
}
