const distance = (r, g, b) => r * r + g * g + b * b;
const hex = rgb => '#' + rgb.map(value => value.toString(16).padStart(2, '0')).join('');

function strokeAroundInk(samples, changes, width, scale) {
  const labels = new Int8Array(changes.length).fill(-1);
  const counts = [0, 0], borders = [0, 0], contacts = [0, 0], exposed = [0, 0];
  for (const {row, col, bucket} of samples) {
    if (bucket.color === 0 || bucket.color === 1) {
      labels[row * width + col] = bucket.color;
      counts[bucket.color]++;
    }
  }
  for (let i = 0; i < labels.length; i++) {
    const color = labels[i];
    if (color < 0) continue;
    const x = i % width;
    for (const offset of [x > 0 ? -1 : 0, x < width - 1 ? 1 : 0, -width, width]) {
      const j = i + offset;
      if (labels[j] !== color) borders[color]++;
      if (labels[j] === 1 - color) contacts[color]++;
      if (!changes[j]) exposed[color]++;
    }
  }
  if (Math.min(...counts) < 8 || contacts[0] < Math.max(6, .13 * Math.min(...counts))) return null;
  const exposure = exposed.map((value, i) => value / Math.max(1, borders[i]));
  const inner = exposure[0] < exposure[1] ? 0 : 1;
  const outer = 1 - inner;
  if (exposure[inner] > .23 || exposure[outer] - exposure[inner] < .23) return null;
  const strokeWidth = Math.max(1, Math.min(50, Math.round(2 * counts[outer] / Math.max(1, borders[inner]) / scale)));
  return {inner, outer, strokeWidth};
}

function textBands(rows) {
  const bands = [];
  const threshold = Math.max(2, Math.ceil(Math.max(...rows) * .08));
  for (let row = 0; row < rows.length; row++) {
    if (rows[row] < threshold) continue;
    const last = bands.at(-1);
    if (last && row - last.end <= 3) last.end = row;
    else bands.push({start: row, end: row});
  }
  return bands;
}

// Compare the source and cleaned page at matching coordinates. The unchanged
// pixels describe the artwork, so only changed, opaque pixels nominate ink.
export function sourceInk(original, edited) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', {willReadFrequently: true});
  if (!ctx || !original || !edited || original === edited ||
      original.naturalWidth !== edited.naturalWidth || original.naturalHeight !== edited.naturalHeight) return () => null;

  return box => {
    const x = Math.max(0, box.x), y = Math.max(0, box.y);
    const width = Math.min(original.naturalWidth, box.x + box.w) - x;
    const height = Math.min(original.naturalHeight, box.y + box.h) - y;
    if (width < 3 || height < 3) return null;
    const scale = Math.min(1, 192 / Math.max(width, height));
    const w = canvas.width = Math.max(1, Math.round(width * scale));
    const h = canvas.height = Math.max(1, Math.round(height * scale));
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(original, x, y, width, height, 0, 0, w, h);
    const before = ctx.getImageData(0, 0, w, h).data;
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(edited, x, y, width, height, 0, 0, w, h);
    const after = ctx.getImageData(0, 0, w, h).data;
    const changes = new Uint8Array(w * h);
    let changed = 0;
    for (let i = 0; i < changes.length; i++) {
      const p = i * 4;
      if (before[p + 3] < 230 || after[p + 3] < 230) continue;
      if (distance(before[p] - after[p], before[p + 1] - after[p + 1], before[p + 2] - after[p + 2]) < 40 ** 2) continue;
      changes[i] = 1;
      changed++;
    }
    if (changed < 6 || changed > changes.length * .6) return null;

    const buckets = new Map();
    const rows = new Uint16Array(h);
    const samples = [];
    for (let i = 0; i < changes.length; i++) {
      if (!changes[i]) continue;
      const row = Math.floor(i / w), col = i % w;
      const p = i * 4;
      const rgb = [before[p], before[p + 1], before[p + 2]];
      const nearby = [col > 0 ? i - 1 : -1, col < w - 1 ? i + 1 : -1, i - w, i + w];
      if (!nearby.some(j => changes[j] && distance(rgb[0] - before[j * 4], rgb[1] - before[j * 4 + 1], rgb[2] - before[j * 4 + 2]) <= 30 ** 2)) continue;
      const key = (rgb[0] >> 4) * 256 + (rgb[1] >> 4) * 16 + (rgb[2] >> 4);
      const bucket = buckets.get(key) ?? {count: 0, exact: new Map()};
      const tone = rgb[0] * 65536 + rgb[1] * 256 + rgb[2];
      bucket.exact.set(tone, (bucket.exact.get(tone) ?? 0) + 1);
      bucket.count++;
      buckets.set(key, bucket);
      rows[row]++;
      samples.push({row, col, bucket});
    }
    const ranked = [...buckets.values()].sort((a, b) => b.count - a.count);
    if (!ranked.length || ranked[0].count < Math.max(4, samples.length * .08)) return null;
    const colors = [];
    for (const bucket of ranked) {
      if (bucket.count < Math.max(4, samples.length * .05) || colors.length >= 4) break;
      const [tone] = [...bucket.exact].reduce((best, candidate) => candidate[1] > best[1] ? candidate : best);
      const rgb = [tone >> 16, (tone >> 8) & 255, tone & 255];
      const similar = colors.findIndex(color => distance(...rgb.map((value, i) => value - color[i])) < 74 ** 2);
      bucket.color = similar < 0 ? colors.push(rgb) - 1 : similar;
    }
    const stroke = colors.length > 1 ? strokeAroundInk(samples, changes, w, scale) : null;
    const primary = stroke?.inner ?? 0;
    const fill = hex(colors[primary]);
    const appearance = {fill, ...(stroke && {outline: hex(colors[stroke.outer]), strokeWidth: stroke.strokeWidth})};
    if (colors.length < 2 || (stroke && colors.length === 2)) return appearance;

    const fillRows = stroke ? new Uint16Array(h) : rows;
    if (stroke) {
      for (const {row, bucket} of samples) if (bucket.color === primary) fillRows[row]++;
    }
    const bands = textBands(fillRows);

    // Local agreement across each line keeps antialias colors and outlines
    // from being interpreted as separate colored words.
    const runs = [];
    let from = 0;
    for (const band of bands) {
      const cellSize = Math.max(5, Math.round((band.end - band.start + 1) * .65));
      const bins = new Map();
      while (from < samples.length && samples[from].row < band.start) from++;
      while (from < samples.length && samples[from].row <= band.end) {
        const {col, bucket} = samples[from++];
        if (bucket.color === undefined || bucket.color === stroke?.outer) continue;
        const cell = Math.floor(col / cellSize);
        const bin = bins.get(cell) ?? new Uint16Array(colors.length);
        bin[bucket.color]++;
        bins.set(cell, bin);
      }
      for (const cell of [...bins.keys()].sort((a, b) => a - b)) {
        const bin = bins.get(cell);
        const total = bin.reduce((sum, count) => sum + count, 0);
        if (total < 4) continue;
        const winner = bin.indexOf(Math.max(...bin));
        const color = winner !== primary && bin[winner] / total >= .72 ? hex(colors[winner]) : fill;
        const last = runs.at(-1);
        if (last?.color === color) last.weight += total;
        else runs.push({color, weight: total});
      }
    }
    return {...appearance, ...(runs.length > 1 && {runs})};
  };
}
