'use client';

import {useEffect, useRef, useState} from 'react';
import {ChevronDown, ChevronUp, GripVertical, X} from 'lucide-react';
import {regionCorners} from './editor-utils';
import {regionType} from './region-types';
import {chapterName} from './translation-flow';

function PreviewImage({slot}) {
  if (!slot) return null;
  const {page, box, number} = slot;
  const polygon = regionCorners(box).map(({x, y}) => (x / page.width * 100) + '% ' + (y / page.height * 100) + '%');
  return <figure className="import-preview-image">
    <div><img src={page.original || page.src} alt={page.name} draggable={false}/>
      <span aria-hidden="true" style={{clipPath: 'polygon(' + polygon.join(',') + ')'}}/>
    </div>
    <figcaption>{page.name} · {regionType(box).label} {number}</figcaption>
  </figure>;
}

export default function ImportPreview({incoming, problems, onApply, onCancel}) {
  const [entries, setEntries] = useState(incoming);
  const [active, setActive] = useState(0);
  const [selected, setSelected] = useState(null);
  const [dragging, setDragging] = useState(null);
  const [dropTarget, setDropTarget] = useState(null);
  const dialog = useRef(null);
  const entry = entries[active];
  const {slots, lines} = entry;
  const slotCount = slots.length;
  const waiting = lines.slice(slotCount).filter(Boolean).length;
  const assigned = lines.slice(0, slotCount).filter(Boolean).length;
  const selectedSlot = slots.includes(selected) ? selected : slots[0];

  useEffect(() => {
    const node = dialog.current;
    node.showModal();
    return () => {if (node.open) node.close();};
  }, []);

  function update(patch) {
    setEntries(previous => previous.map((item, index) => index === active ? {...item, ...patch} : item));
  }
  function canMove(from, to) {
    return from !== to && !!slots[from] && slots[from].page.id === slots[to]?.page.id;
  }
  function moveRegion(from, to) {
    if (!canMove(from, to)) return;
    const order = slots.slice();
    const [slot] = order.splice(from, 1);
    order.splice(to, 0, slot);
    update({slots: order});
    setSelected(slot);
  }
  function setLineAside(index) {
    const next = lines.slice();
    const [line] = next.splice(index, 1);
    next.splice(Math.min(next.length, slotCount - 1), 0, '');
    while (next.length < slotCount) next.push('');
    next.push(line);
    update({lines: next});
  }
  function toggleGap(index) {
    const next = lines.slice();
    if (lines[index]) next.splice(index, 0, '');
    else next.splice(index, 1);
    update({lines: next});
  }
  function assignWaiting(index) {
    const next = lines.slice();
    const gap = next.findIndex((text, index) => index < slotCount && !text);
    if (gap < 0) return;
    const [text] = next.splice(index, 1);
    next[gap] = text;
    update({lines: next});
    setSelected(slots[gap]);
  }
  function finishDrag() {
    setDragging(null);
    setDropTarget(null);
  }

  return <dialog ref={dialog} className="modal translation-preview" aria-labelledby="translation-preview-title"
    onCancel={event => {event.preventDefault(); onCancel();}}
    onDrop={event => {event.preventDefault(); event.stopPropagation();}}>
    <div className="modal-title">
      <h2 id="translation-preview-title">Preview translation import</h2>
      <button type="button" className="icon-button" aria-label="Close import preview" onClick={onCancel}><X size={17}/></button>
    </div>
    <div className="translation-preview-controls">
      <label className="field-label">Chapter
        <select value={active} onChange={event => {
          setActive(Number(event.target.value));
          setSelected(null);
          finishDrag();
        }}>
          {entries.map((item, index) => <option key={item.chapter} value={index}>{chapterName(item.chapter)}</option>)}
        </select>
      </label>
      <div className="preview-file"><strong>{entry.fileName}</strong>
        <span aria-live="polite">{assigned} matched · {slotCount - assigned} without a line · {waiting} waiting</span>
      </div>
    </div>
    {!!problems.length && <p className="import-problems">Skipped {problems.join(', ')}.</p>}
    <div className="translation-preview-body">
      <div className="translation-preview-results">
        {!!slots.length && <p className="field-note">Drag regions within a page to change the reading order. Select a region to see it on the image.</p>}
        <ol className="import-mapping">
          {slots.map((slot, index) => {
            const {page, box, number} = slot;
            const mapped = lines[index];
            const label = regionType(box).label + ' ' + number;
            const picked = selectedSlot === slot;
            const canReorder = canMove(index, index - 1) || canMove(index, index + 1);
            const kept = mapped === undefined && box.translationIndex == null && !!box.text?.trim();
            return <li key={page.id + ':' + box.id} className={dropTarget === index ? 'drop-target' : picked ? 'selected' : ''}
              onDragOver={event => {
                if (dragging === null || !canMove(dragging, index)) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                setDropTarget(index);
              }}
              onDragLeave={event => {
                if (!event.currentTarget.contains(event.relatedTarget)) setDropTarget(null);
              }}
              onDrop={event => {
                event.preventDefault();
                if (dragging !== null) moveRegion(dragging, index);
                finishDrag();
              }}>
              <div className="import-mapping-heading">
                <span className="import-grip" draggable={canReorder} title={canReorder ? 'Drag to reorder within this page' : undefined}
                  onDragStart={event => {
                    event.dataTransfer.effectAllowed = 'move';
                    event.dataTransfer.setData('text/plain', box.id);
                    setDragging(index);
                  }} onDragEnd={finishDrag}><GripVertical size={16}/></span>
                <button type="button" className="import-destination" aria-pressed={picked} onClick={() => setSelected(slot)}>
                  <strong>{label}</strong><small>{page.name}</small>
                </button>
                <button type="button" className="icon-button" aria-label={'Move ' + label + ' earlier'}
                  disabled={!canMove(index, index - 1)} onClick={() => moveRegion(index, index - 1)}><ChevronUp size={15}/></button>
                <button type="button" className="icon-button" aria-label={'Move ' + label + ' later'}
                  disabled={!canMove(index, index + 1)} onClick={() => moveRegion(index, index + 1)}><ChevronDown size={15}/></button>
              </div>
              <div className={'import-line' + (!mapped && !kept ? ' import-line-empty' : '')}>
                {mapped || (kept ? box.text : 'No translation for this region')}
              </div>
              {box.text?.trim() && !kept && box.text !== mapped && <small className="import-existing">Current text · {box.text}</small>}
              {(mapped !== undefined) && <div className="import-mapping-actions">
                <button type="button" className="button secondary" onClick={() => toggleGap(index)}>{mapped ? 'Leave a gap' : 'Remove gap'}</button>
                {mapped && <button type="button" className="button secondary" onClick={() => setLineAside(index)}>Set line aside</button>}
              </div>}
            </li>;
          })}
        </ol>
        {!slots.length && <p>No active regions in this chapter. Lines will wait for regions.</p>}
        {waiting > 0 && <section className="import-waiting">
          <h3>Waiting lines ({waiting})</h3>
          <ol>{lines.slice(slotCount).map((line, index) => line && <li key={index}>
            <span>{line}</span>
            {slotCount > assigned && <button type="button" className="button secondary"
              onClick={() => assignWaiting(slotCount + index)}>Fill next gap</button>}
          </li>)}</ol>
        </section>}
      </div>
      <PreviewImage slot={selectedSlot}/>
    </div>
    <footer className="translation-preview-footer">
      <button type="button" className="button secondary" onClick={onCancel}>Cancel</button>
      <button type="button" className="button primary" onClick={() => onApply(entries)}>Apply import</button>
    </footer>
  </dialog>;
}
