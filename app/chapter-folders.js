export const imageFile = file => file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|avif|bmp|svg)$/i.test(file.name);

export function groupFolderImages(entries, chapterOverride) {
  const groups = new Map();
  for (const {file, path} of entries) {
    if (!imageFile(file)) continue;
    const parts = path.split('/');
    const chapter = chapterOverride || parts.slice(1, -1).join('/') || parts[0];
    if (!groups.has(chapter)) groups.set(chapter, []);
    groups.get(chapter).push({file, path});
  }
  return [...groups].map(([chapter, pages]) => ({chapter, pages, selected: true}));
}

export function droppedFolderSources(transfer) {
  // Drag data is only accessible during the drop event. Capture entries before reading any folders.
  const items = Array.from(transfer.items || []).filter(item => item.kind === 'file');
  const sources = items.map(item => ({entry: item.getAsEntry?.() ?? item.webkitGetAsEntry?.(), item}));
  const folders = sources.filter(({entry}) => entry?.isDirectory).map(({entry}) => entry);
  const files = folders.length
    ? sources.filter(({entry}) => !entry?.isDirectory).map(({item}) => item.getAsFile()).filter(Boolean)
    : Array.from(transfer.files);
  return {folders, files: files.filter(imageFile)};
}

async function readFolder(folder, signal) {
  const files = [];
  async function visit(entry, prefix) {
    signal.throwIfAborted();
    const path = prefix + entry.name;
    if (entry.isFile) {
      const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
      if (imageFile(file)) files.push({file, path});
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      for (;;) {
        signal.throwIfAborted();
        const children = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        if (!children.length) break;
        for (const child of children) await visit(child, path + '/');
      }
    }
  }
  await visit(folder, '');
  return files;
}

export async function readDroppedChapters(folders, signal) {
  const groups = [], skipped = [];
  for (const folder of folders) {
    signal.throwIfAborted();
    try {
      const entries = await readFolder(folder, signal);
      const chapters = groupFolderImages(entries, folders.length > 1 ? folder.name : undefined);
      if (chapters.length) groups.push(...chapters);
      else skipped.push(folder.name);
    } catch (error) {
      signal.throwIfAborted();
      skipped.push(folder.name);
    }
  }
  return {groups, skipped};
}

export function appendFolderGroups(existing, incoming) {
  const names = new Set(existing.map(group => group.chapter));
  const added = incoming.map(group => {
    let chapter = group.chapter;
    for (let suffix = 2; names.has(chapter); suffix++) chapter = group.chapter + ' (' + suffix + ')';
    names.add(chapter);
    return {...group, chapter};
  });
  return [...existing, ...added];
}
