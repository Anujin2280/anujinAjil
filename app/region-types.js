export const regionTypes = {
  bubble: {label: 'Bubble', option: 'Dialogue bubble', fontId: 'font-family', fontKey: 'font', sizeKey: 'textSize'},
  narration: {label: 'Narration', option: 'Narration', fontId: 'narration-font-family', fontKey: 'narrationFont', sizeKey: 'narrationTextSize'},
  other: {label: 'Other', option: 'Other', fontId: 'other-font-family', fontKey: 'otherFont', sizeKey: 'otherTextSize'},
};

export const regionKind = box => Object.hasOwn(regionTypes, box?.kind) ? box.kind : 'bubble';
export const regionType = box => regionTypes[regionKind(box)];
export const isManualRegion = box => box?.kind === 'other';
