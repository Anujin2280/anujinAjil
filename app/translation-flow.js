import {regionType} from './region-types';

export function insertReadingRegion(regions, region) {
  const middle = region.y + region.h / 2;
  const index = regions.findIndex(box => {
    const overlap = Math.min(region.y + region.h, box.y + box.h) - Math.max(region.y, box.y);
    if (overlap >= Math.min(region.h, box.h) / 2) {
      return region.x + region.w / 2 > box.x + box.w / 2;
    }
    return middle < box.y + box.h / 2;
  });
  if (index === -1) return [...regions, region];
  return [...regions.slice(0, index), region, ...regions.slice(index)];
}

export const chapterOf = page => page?.chapter || '';
export const chapterName = chapter => chapter || 'Default chapter';

export function activeRegionOrder(pages) {
  return pages.flatMap(page => page.regions.filter(box => box.active).map(box => box.id));
}

export function storedTranslations(value) {
  const entries = Array.isArray(value) ? [['', value]] : Object.entries(value || {});
  return Object.fromEntries(entries.filter(([, lines]) =>
    Array.isArray(lines) && lines.every(line => typeof line === 'string')));
}

export function chapterLines(translations, chapter) {
  return Object.hasOwn(translations, chapter) ? translations[chapter] : [];
}

export function placeTranslations(pages, chapter, sentences, fonts) {
  let index = 0;
  return pages.map(page => {
    if (chapterOf(page) !== chapter) return page;
    const regions = page.regions.map(box => {
      if (box.active && index < sentences.length) {
        const translationIndex = index++;
        const text = sentences[translationIndex];
        const font = fonts ? fonts[regionType(box).fontKey] : box.font;
        if (box.translationIndex === translationIndex && box.text === text && box.font === font) return box;
        return {...box, text, font, translationIndex,
          reviewed: box.text === text && box.reviewed === true};
      }
      return box.translationIndex == null ? box : {...box, text: '', translationIndex: null, reviewed: false};
    });
    return regions.some((box, i) => box !== page.regions[i]) ? {...page, regions} : page;
  });
}

export function reflowTranslations(previous, next, translations) {
  let result = next;
  for (const [chapter, lines] of Object.entries(translations)) {
    if (!lines.length) continue;
    const order = activeRegionOrder(previous.filter(page => chapterOf(page) === chapter));
    const updated = activeRegionOrder(next.filter(page => chapterOf(page) === chapter));
    if (order.length !== updated.length || !order.every((id, i) => id === updated[i])) {
      result = placeTranslations(result, chapter, lines);
    }
  }
  return result;
}

export function createTranslationPreview(pages, chapter, fileName, lines) {
  const slots = pages.filter(page => chapterOf(page) === chapter).flatMap(page =>
    page.regions.flatMap((box, index) => box.active ? [{page, box, number: index + 1}] : []));
  return {chapter, fileName, slots, lines};
}

export function applyPreviewOrder(pages, slots) {
  const orders = new Map();
  for (const {page, box} of slots) {
    if (!orders.has(page.id)) orders.set(page.id, []);
    orders.get(page.id).push(box.id);
  }
  return pages.map(page => {
    const order = orders.get(page.id);
    if (!order) return page;
    const active = new Map(page.regions.filter(box => box.active).map(box => [box.id, box]));
    let index = 0;
    const regions = page.regions.map(box => box.active ? active.get(order[index++]) || box : box);
    return regions.some((box, i) => box !== page.regions[i]) ? {...page, regions} : page;
  });
}
