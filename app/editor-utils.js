import Papa from 'papaparse';
import {rasterize} from './raster';
import {sourceInk} from './source-ink';
import {isManualRegion, regionType} from './region-types';

export const uid = () => crypto.randomUUID();
export const makeRegion = (rect, style, text = '') => ({...rect, ...style, id: uid(), text, active: true});
export const readData = file => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = reject;
  reader.readAsDataURL(file);
});
export const loadImage = src => new Promise((resolve, reject) => {
  const image = new Image();
  image.onload = () => resolve(image);
  image.onerror = () => reject(new Error('Could not read the image.'));
  image.src = src;
});
export const safeName = name => name.trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 140) || 'Inkwell';
export const pageName = (page, index, digits = 3) => String(index + 1).padStart(digits, '0') + '-' + safeName(page.name.replace(/\.[^.]+$/, '')) + '.png';

export const DEFAULT_TEXT_SIZE = 30;
export const DEFAULT_STROKE_WIDTH = 8;
export const COMIC_FONT = 'Balsamiq Sans';
export const textSize = value => Number.isFinite(value) ? Math.min(600, Math.max(1, Math.round(value))) : DEFAULT_TEXT_SIZE;
export function regionTextSize(style, region) {
  if (isManualRegion(region) && Number.isFinite(region.otherTextSizeOverride)) return textSize(region.otherTextSizeOverride);
  return textSize(style[regionType(region).sizeKey] ?? style.textSize);
}
export const outlineSize = value => Number.isFinite(value) ? Math.min(50, Math.max(0, Math.round(value))) : null;

export function loadComicFont() {
  return Promise.all([400, 700].map(weight => document.fonts.load(weight + ' 30px "' + COMIC_FONT + '"', 'ӨөҮүЁё')));
}

export function hexColor(value) {
  const hex = value.trim().replace(/^#/, '').toUpperCase();
  if (/^[0-9A-F]{6}$/.test(hex)) return '#' + hex;
  if (/^[0-9A-F]{3}$/.test(hex)) return '#' + Array.from(hex, digit => digit.repeat(2)).join('');
  return null;
}

const linear = Array.from({length: 256}, (_, byte) => {
  const channel = byte / 255;
  return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055)**2.4;
});

export const colorMode = style => isManualRegion(style) ? 'manual' : style.colorMode ?? (style.autoColor === false ? 'manual' : 'source');
export const needsSourceStyle = box => !isManualRegion(box) &&
  (colorMode(box) === 'source' || (box.strokeWidth !== 0 && (box.strokeWidth == null || !box.strokeColor)));

export function textPalette(image, original) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 16;
  const context = canvas.getContext('2d', {willReadFrequently: true});
  const cache = new Map();
  const sourceCache = new Map();
  const readSourceInk = sourceInk(original, image);
  function detectedPalette(region) {
    if (isManualRegion(region)) return {fill: region.color || '#16161a'};
    const mode = colorMode(region);
    const source = region.sourceBounds ?? region;
    const sourceKey = [source.x, source.y, source.w, source.h].join(':');
    if (!sourceCache.has(sourceKey) && needsSourceStyle(region)) sourceCache.set(sourceKey, readSourceInk(source));
    const matched = sourceCache.get(sourceKey);
    if (mode === 'source' && matched) return matched;
    const matchedDetails = matched && {outline: matched.outline, strokeWidth: matched.strokeWidth};
    if (mode === 'manual' || !image || !context) return {...matchedDetails, fill: region.color};
    const key = [mode, region.x, region.y, region.w, region.h].join(':');
    const previous = cache.get(region.id);
    if (previous?.key === key) return previous.palette;
    const x = Math.max(0, region.x);
    const y = Math.max(0, region.y);
    const width = Math.min(image.naturalWidth, region.x + region.w) - x;
    const height = Math.min(image.naturalHeight, region.y + region.h) - y;
    if (width <= 0 || height <= 0) return {fill: region.color};
    context.clearRect(0, 0, 16, 16);
    context.imageSmoothingEnabled = false;
    context.drawImage(image, x, y, width, height, 0, 0, 16, 16);
    const {data} = context.getImageData(0, 0, 16, 16);
    let dark = 0, light = 0, transparent = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 210) {transparent++; continue;}
      const luminance = .2126 * linear[data[i]] + .7152 * linear[data[i + 1]] + .0722 * linear[data[i + 2]];
      if (luminance < .179) dark++;
      else light++;
    }
    const isDark = dark > light;
    const mixed = Math.min(dark, light) >= (dark + light) * .10 || transparent > 25;
    const palette = {...matchedDetails, fill: isDark ? '#ffffff' : '#000000',
      outline: matchedDetails?.outline ?? (mixed ? (isDark ? '#000000' : '#ffffff') : null)};
    cache.set(region.id, {key, palette});
    return palette;
  }
  return region => {
    const ink = detectedPalette(region);
    const override = colorMode(region) === 'source' && region.textColorOverride;
    return override ? {fill: override, outline: ink.outline, strokeWidth: ink.strokeWidth} : ink;
  };
}

function fitBox(box, page, width, height) {
  const left = box.align === 'left' ? box.x : box.align === 'right' ? box.x + box.w - width : box.x + (box.w - width) / 2;
  const x = Math.max(0, Math.min(page.width - width, left));
  const reach = Math.max(box.h, box.w / 3);
  let top = Math.max(0, box.y - reach), bottom = Math.min(page.height, box.y + box.h + reach);
  for (const other of page.regions) {
    if (other.id === box.id || !other.active || other.x >= x + width || other.x + other.w <= x) continue;
    const edge = other.y + other.h;
    if (edge <= box.y) top = Math.max(top, Math.min(box.y, edge + 4));
    if (other.y >= box.y + box.h) bottom = Math.min(bottom, Math.max(box.y + box.h, other.y - 4));
  }
  const h = Math.min(height, bottom - top);
  const y = Math.max(top, Math.min(bottom - h, box.y + (box.h - h) / 2));
  return {...box, x, y, w: width, h};
}

function availableWidth(box, page) {
  let left = 0, right = page.width;
  for (const other of page.regions) {
    if (other.id === box.id || !other.active || other.y >= box.y + box.h || other.y + other.h <= box.y) continue;
    if (other.x + other.w <= box.x) left = Math.max(left, Math.min(box.x, other.x + other.w + 4));
    if (other.x >= box.x + box.w) right = Math.min(right, Math.max(box.x + box.w, other.x - 4));
  }
  if (box.align === 'left') return right - box.x;
  if (box.align === 'right') return box.x + box.w - left;
  const center = box.x + box.w / 2;
  return 2 * Math.min(center - left, right - center);
}

function measureLines(ctx, text, usableWidth, lineHeight) {
  const wrapped = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.trim().split(/\s+/)) {
      const next = line ? line + ' ' + word : word;
      if (ctx.measureText(next).width <= usableWidth) {line = next; continue;}
      if (line) wrapped.push(line);
      line = '';
      for (const letter of Array.from(word)) {
        if (line && ctx.measureText(line + letter).width > usableWidth) {wrapped.push(line); line = '';}
        line += letter;
      }
    }
    wrapped.push(line);
  }

  let top = Infinity, bottom = -Infinity, width = 0;
  const lines = [];
  for (const [i, line] of wrapped.entries()) {
    if (!line.trim()) continue;
    const y = i * lineHeight;
    const metrics = ctx.measureText(line);
    top = Math.min(top, y - metrics.actualBoundingBoxAscent);
    bottom = Math.max(bottom, y + metrics.actualBoundingBoxDescent);
    width = Math.max(width, metrics.width, metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight);
    lines.push({text: line, y, metrics});
  }
  return {lines, top, width, height: bottom - top};
}

export function pageLettering(page, style, palette, ctx = document.createElement('canvas').getContext('2d')) {
  return (base, inspect = false) => {
    const hasText = base.active && base.text?.trim() && base.w >= 4 && base.h >= 4;
    if ((!hasText && inspect !== true) || !ctx) return {box: base, lines: []};
    const fontSize = regionTextSize(style, base);
    const ink = palette(base);
    const groupFont = style[regionType(base).fontKey];
    const family = (isManualRegion(base) ? base.font || groupFont : groupFont || base.font) || 'Arial';
    const fallbacks = '"' + COMIC_FONT + '", Arial, sans-serif';
    const strokeWidth = outlineSize(base.strokeWidth) ?? DEFAULT_STROKE_WIDTH;
    const outline = base.strokeColor || ink.outline || '#ffffff';
    const font = (base.bold ? '700 ' : '400 ') + fontSize + 'px "' + family + '", ' + fallbacks;
    const typography = {ink, outline, strokeWidth, font};
    if (!hasText) return {box: base, lines: [], ...typography};
    ctx.font = font;

    const auto = !isManualRegion(base) && base.autoFit !== false;
    const padding = Math.min(base.w, base.h) * .04;
    const outlineInset = outline && strokeWidth ? strokeWidth / 2 : 0;
    const inset = auto ? Math.max(4, fontSize * .12, outlineInset + 2)
      : Math.min(Math.min(base.w, base.h) / 4, Math.max(padding, outlineInset));
    let widestGlyph = 0;
    if (auto && base.w < fontSize * 2) {
      for (const glyph of new Set(base.text)) widestGlyph = Math.max(widestGlyph, ctx.measureText(glyph).width);
    }
    const width = auto ? Math.min(page.width, Math.max(base.w, widestGlyph + 2 * inset)) : base.w;
    const lineHeight = fontSize * 1.16;
    let measured = measureLines(ctx, base.text, Math.max(1, width - inset * 2), lineHeight);
    if (auto && measured.height + inset * 2 > base.h + lineHeight) {
      const expanded = Math.min(availableWidth(base, page), width * 1.35);
      if (expanded >= width + inset) {
        const alternative = measureLines(ctx, base.text, expanded - inset * 2, lineHeight);
        if (alternative.height < measured.height) measured = alternative;
      }
    }
    const {lines, width: textWidth, height: textHeight, top} = measured;
    if (!lines.length) return {box: base, lines};
    const box = auto ? fitBox(base, page, Math.min(page.width, Math.ceil(textWidth + 2 * inset)), Math.ceil(textHeight + 2 * inset)) : base;
    const baseline = box.y + Math.max(inset, (box.h - textHeight) / 2) - top;
    return {box, lines, baseline, ...typography, inset,
      overflow: textHeight + 2 * inset > box.h + 1 || textWidth + 2 * inset > box.w + 1};
  };
}

export function regionMatrix(box) {
  const angle = (box.rotation || 0) * Math.PI / 180;
  const skew = Math.tan((box.skew || 0) * Math.PI / 180);
  const cos = Math.cos(angle), sin = Math.sin(angle);
  return {a: cos, b: sin, c: cos * skew - sin, d: sin * skew + cos};
}

export function regionCorners(box) {
  const {a, b, c, d} = regionMatrix(box);
  const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => {
    const x = sx * box.w / 2, y = sy * box.h / 2;
    return {x: cx + a * x + c * y, y: cy + b * x + d * y, sx, sy};
  });
}

export function paintText(ctx, layout) {
  const {box, lines, baseline, font, ink, outline, strokeWidth, inset} = layout;
  if (!lines.length) return;
  ctx.save();
  if (box.rotation || box.skew) {
    const {a, b, c, d} = regionMatrix(box);
    const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
    ctx.translate(cx, cy);
    ctx.transform(a, b, c, d, 0, 0);
    ctx.translate(-cx, -cy);
  }
  ctx.beginPath();
  ctx.rect(box.x, box.y, box.w, box.h);
  ctx.clip();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.font = font;
  if (outline && strokeWidth) {
    ctx.strokeStyle = outline;
    ctx.lineJoin = 'round';
    ctx.lineWidth = strokeWidth;
  }

  const wordCount = ink.runs ? lines.reduce((total, line) => total + line.text.split(' ').length, 0) : 0;
  const runs = wordCount > 1 ? ink.runs : null;
  const weight = runs?.reduce((total, run) => total + run.weight, 0) ?? 0;
  let word = 0, color = 0, end = runs?.[0].weight ?? 0;
  for (const {text, y, metrics} of lines) {
    const x = box.align === 'center'
      ? box.x + box.w / 2 + (metrics.actualBoundingBoxLeft - metrics.actualBoundingBoxRight) / 2
      : box.align === 'right' ? box.x + box.w - inset - metrics.actualBoundingBoxRight : box.x + inset + metrics.actualBoundingBoxLeft;
    if (outline && strokeWidth) ctx.strokeText(text, x, baseline + y);
    if (!runs) {
      ctx.fillStyle = ink.fill;
      ctx.fillText(text, x, baseline + y);
      continue;
    }
    let prefix = '';
    for (const part of text.split(' ')) {
      const position = (word++ + .5) / wordCount * weight;
      while (position > end && color < runs.length - 1) end += runs[++color].weight;
      ctx.fillStyle = runs[color].color;
      ctx.fillText(part, x + ctx.measureText(prefix).width, baseline + y);
      prefix += part + ' ';
    }
  }
  ctx.restore();
}
export async function renderPage(page, signal, style = {}) {
  const regions = page.regions.filter(region => region.active && region.text);
  const stickers = page.stickers ?? [];
  if (!regions.length && !stickers.length) {
    const response = await fetch(page.src, {signal});
    if (!response.ok) throw new Error('Could not read ' + page.name + '.');
    const original = await response.blob();
    const bytes = new Uint8Array(await original.slice(0, 8).arrayBuffer());
    if ([137, 80, 78, 71, 13, 10, 26, 10].every((value, i) => bytes[i] === value)) return original;
  }
  await document.fonts.ready;
  const [image, original, stickerImages] = await Promise.all([
    loadImage(page.src),
    page.original && page.original !== page.src && regions.some(needsSourceStyle)
      ? loadImage(page.original).catch(() => null) : null,
    Promise.all(stickers.map(sticker => loadImage(sticker.src))),
  ]);
  signal?.throwIfAborted();
  const letter = pageLettering(page, style, textPalette(image, original));
  const layouts = regions.map(region => {
    const layout = letter(region);
    const edges = regionCorners(layout.box).map(corner => corner.y);
    return {layout, top: Math.min(...edges), bottom: Math.max(...edges)};
  });
  return rasterize(image, page.width, page.height, (ctx, top, height) => {
    signal?.throwIfAborted();
    for (const entry of layouts) {
      if (entry.top < top + height && entry.bottom > top) paintText(ctx, entry.layout);
    }
    stickers.forEach(({x, y, w, h}, i) => {
      if (y < top + height && y + h > top) ctx.drawImage(stickerImages[i], x, y, w, h);
    });
  });
}
export function parseTranslations(file, contents) {
  const kind = file.name.split('.').pop().toLowerCase();
  let rows;
  if (kind === 'json') {
    const parsed = JSON.parse(contents);
    rows = Array.isArray(parsed) ? parsed : parsed.sentences || parsed.translations;
  } else if (kind === 'csv') {
    const {data, errors} = Papa.parse(contents, {skipEmptyLines: 'greedy'});
    if (errors.some(error => error.type === 'Quotes')) throw new Error('Check the CSV quotation marks.');
    const column = data[0]?.findIndex(value => /^(translation|translated|text|sentence)$/i.test(value.trim())) ?? -1;
    rows = (column < 0 ? data : data.slice(1)).map(row => row[column < 0 ? 0 : column]);
  } else if (kind === 'txt') rows = contents.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (!Array.isArray(rows)) throw new Error('Use TXT, CSV, or a JSON array of translations.');
  return rows.map(row => typeof row === 'string' ? row : row?.translation ?? row?.text ?? row?.sentence).filter(value => typeof value === 'string' && value.trim()).map(value => value.trim());
}
export async function registerFont(font) {
  const face = new FontFace(font.family, 'url("' + font.data + '")');
  await face.load();
  document.fonts.add(face);
}

export function thumbnail(image) {
  const scale = Math.min(1, 144 / image.naturalWidth, 192 / image.naturalHeight);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/webp', .78);
}

export async function enginePage(action, body, signal, onProgress) {
  const type = 'application/vnd.inkwell.page';
  signal?.throwIfAborted();
  const operation = signal ? uid() : null;
  const headers = operation ? {Accept: type, 'X-Inkwell-Operation': operation} : {Accept: type};
  const cancel = () => {fetch('/engine/cancel/' + operation, {method: 'POST', keepalive: true}).catch(() => {});};
  signal?.addEventListener('abort', cancel, {once: true});
  const tracker = operation && onProgress ? new AbortController() : null;
  let timer;
  async function pollProgress() {
    try {
      const response = await fetch('/engine/progress/' + operation, {signal: tracker.signal, cache: 'no-store'});
      if (response.ok) {
        const {progress} = await response.json();
        if (!tracker.signal.aborted && Number.isFinite(progress)) onProgress(progress);
      }
    } catch {
      // Missing progress updates do not affect the page request.
    } finally {
      if (!tracker.signal.aborted) timer = setTimeout(pollProgress, 160);
    }
  }
  if (tracker) timer = setTimeout(pollProgress, 120);
  try {
    const response = await fetch('/engine/' + action, {method: 'POST', headers, body, signal});
    if (response.ok && response.headers.get('Content-Type')?.startsWith(type)) {
      const blob = await response.blob();
      if (blob.size < 4) throw new Error('Incomplete image response.');
      const size = new DataView(await blob.slice(0, 4).arrayBuffer()).getUint32(0);
      if (size > blob.size - 4) throw new Error('Incomplete image response.');
      const data = JSON.parse(await blob.slice(4, 4 + size).text());
      return {...data, image: blob.slice(4 + size, blob.size, 'image/png')};
    }
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw new Error(data?.detail || 'AI ' + action + ' did not complete.');
    return data;
  } finally {
    clearTimeout(timer);
    tracker?.abort();
    signal?.removeEventListener('abort', cancel);
  }
}

export async function renderPageStack(layers, width, height, original = false, signal, onProgress) {
  let loaded = 0;
  const images = await Promise.all(layers.map(async ({page}) => {
    const image = await loadImage(original ? (page.original || page.src) : page.src);
    loaded++;
    onProgress?.(.15 * loaded / layers.length);
    return image;
  }));
  signal?.throwIfAborted();
  const result = await rasterize(null, width, height, (ctx, top, rows) => {
    signal?.throwIfAborted();
    layers.forEach(({page, x, y}, i) => {
      const start = Math.max(top, y);
      const end = Math.min(top + rows, y + page.height);
      if (end <= start) return;
      ctx.drawImage(images[i], 0, start - y, page.width, end - start, x, start, page.width, end - start);
    });
  }, onProgress && (rows => onProgress(.15 + .75 * rows / height)));
  signal?.throwIfAborted();
  onProgress?.(1);
  return result;
}

export async function checkPageSeam(first, second, signal) {
  const width = Math.max(first.width, second.width);
  const depth = Math.min(720, Math.max(70, Math.ceil(width * .55)));
  const top = Math.min(first.height, depth), bottom = Math.min(second.height, depth);
  if (Math.min(top, bottom) < 8) return false;
  const [upper, lower] = await Promise.all([
    loadImage(first.original || first.src), loadImage(second.original || second.src),
  ]);
  const png = await rasterize(null, width, top + bottom, (ctx, y, rows) => {
    signal.throwIfAborted();
    for (const [image, page, offset, sourceY, height] of [
      [upper, first, 0, first.height - top, top], [lower, second, top, 0, bottom],
    ]) {
      const start = Math.max(offset, y), end = Math.min(offset + height, y + rows);
      if (end > start) ctx.drawImage(image, 0, sourceY + start - offset, page.width, end - start,
        Math.floor((width - page.width) / 2), start, page.width, end - start);
    }
  });
  const form = new FormData();
  form.append('file', png, 'page-seam.png');
  form.append('seam', top);
  return (await enginePage('check-seam', form, signal)).merge;
}
