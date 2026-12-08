// Keep the original pixel grid. Large pages are composed in horizontal strips.
const pngSignature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const crcTable = Uint32Array.from({length: 256}, (_, byte) => {
  let crc = byte;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  return crc >>> 0;
});

function chunk(name, bytes) {
  const header = new Uint8Array(8);
  new DataView(header.buffer).setUint32(0, bytes.length);
  header.set(new TextEncoder().encode(name), 4);
  let crc = 0xffffffff;
  for (const value of header.subarray(4)) crc = (crc >>> 8) ^ crcTable[(crc ^ value) & 255];
  for (const value of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ value) & 255];
  const footer = new Uint8Array(4);
  new DataView(footer.buffer).setUint32(0, (crc ^ 0xffffffff) >>> 0);
  return [header, bytes, footer];
}

export function bitmap(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function drawStrip(ctx, image, width, top, height, paint) {
  ctx.clearRect(0, 0, width, height);
  if (image) ctx.drawImage(image, 0, top, width, height, 0, 0, width, height);
  ctx.save();
  ctx.translate(0, -top);
  paint(ctx, top, height);
  ctx.restore();
}

export async function rasterize(image, width, height, paint, onRows) {
  if (width <= 10000 && height <= 10000 && width * height <= 24_000_000) {
    const canvas = bitmap(width, height);
    const ctx = canvas.getContext('2d');
    if (ctx) {
      drawStrip(ctx, image, width, 0, height, paint);
      onRows?.(height);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      canvas.width = 1;
      canvas.height = 1;
      if (blob) return blob;
    }
  }
  return stripPNG(image, width, height, paint, onRows);
}

async function stripPNG(image, width, height, paint, onRows) {
  const stripHeight = Math.max(1, Math.min(256, Math.floor(1_000_000 / width)));
  const canvas = bitmap(width, stripHeight);
  const ctx = canvas.getContext('2d', {willReadFrequently: true});
  if (!ctx) throw new Error('The browser could not allocate an image strip.');
  let top = 0;
  let lastYield = performance.now();
  const source = new ReadableStream({
    async pull(controller) {
      if (top >= height) {
        canvas.width = 1;
        canvas.height = 1;
        controller.close();
        return;
      }
      const rows = Math.min(stripHeight, height - top);
      drawStrip(ctx, image, width, top, rows, paint);
      const {data} = ctx.getImageData(0, 0, width, rows);
      const stride = width * 4;
      const scanlines = new Uint8Array((stride + 1) * rows);
      for (let y = 0; y < rows; y++) {
        // PNG Sub filter preserves pixels and compresses long runs of flat color well.
        const src = y * stride;
        const dst = y * (stride + 1);
        scanlines[dst] = 1;
        scanlines.set(data.subarray(src, src + 4), dst + 1);
        for (let x = 4; x < stride; x++) scanlines[dst + 1 + x] = data[src + x] - data[src + x - 4];
      }
      controller.enqueue(scanlines);
      top += rows;
      onRows?.(top);
      if (onRows && performance.now() - lastYield >= 24) {
        // Let the browser paint progress and handle Stop between strips.
        await new Promise(resolve => setTimeout(resolve, 0));
        lastYield = performance.now();
      }
    }
  });
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 8;
  header[9] = 6;
  const parts = [pngSignature, ...chunk('IHDR', header)];
  const reader = source.pipeThrough(new CompressionStream('deflate')).getReader();
  while (true) {
    const {value, done} = await reader.read();
    if (done) break;
    parts.push(...chunk('IDAT', value));
  }
  parts.push(...chunk('IEND', new Uint8Array()));
  return new Blob(parts, {type: 'image/png'});
}

export function brushStroke(ctx, points, radius, color) {
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = radius * 2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.arc(points[0].x, points[0].y, radius, 0, Math.PI * 2);
  ctx.fill();
  if (points.length > 1) {
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (const p of points.slice(1)) ctx.lineTo(p.x, p.y);
    ctx.stroke();
  }
}
