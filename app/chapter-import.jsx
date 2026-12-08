'use client';

import {useEffect, useRef} from 'react';
import {FolderOpen, X} from 'lucide-react';

export default function ChapterImport({draft, reading, onPick, onSelect, onAll, onApply, onCancel}) {
  const dialog = useRef(null);
  const input = useRef(null);
  const selected = draft.groups.filter(group => group.selected);
  const count = selected.reduce((sum, group) => sum + group.pages.length, draft.files.length);

  useEffect(() => {
    const node = dialog.current;
    node.showModal();
    return () => {if (node.open) node.close();};
  }, []);

  return <dialog ref={dialog} className="modal folder-import" aria-labelledby="folder-import-title"
    onCancel={event => {event.preventDefault(); onCancel();}}>
    <div className="modal-title">
      <h2 id="folder-import-title">Add chapter folders</h2>
      <button type="button" className="icon-button" aria-label="Close chapter import" onClick={onCancel}><X size={17}/></button>
    </div>
    <input hidden type="file" ref={input} webkitdirectory="" multiple onChange={event => {
      const files = Array.from(event.target.files);
      event.target.value = '';
      if (files.length) onPick(files);
    }}/>
    <p>Drop several folders here, or choose a parent folder and select its chapters. Choose another folder to add to the same batch.</p>
    <div className="chapter-import-actions">
      <button type="button" className="button secondary" disabled={reading} onClick={() => input.current.click()}>
        <FolderOpen size={15}/> {draft.groups.length ? 'Choose another folder' : 'Choose folder'}
      </button>
      {!!draft.groups.length && <button type="button" className="button secondary"
        onClick={() => onAll(selected.length !== draft.groups.length)}>
        {selected.length === draft.groups.length ? 'Clear selection' : 'Select all'}
      </button>}
    </div>
    {reading && <p role="status">Reading folders…</p>}
    {draft.message && <p role="status">{draft.message}</p>}
    {!!draft.groups.length && <ul className="chapter-import-list">
      {draft.groups.map(group => <li key={group.chapter}>
        <label>
          <input type="checkbox" checked={group.selected} onChange={event => onSelect(group.chapter, event.target.checked)}/>
          <strong>{group.chapter}</strong>
          <small>{group.pages.length} {group.pages.length === 1 ? 'page' : 'pages'}</small>
        </label>
      </li>)}
    </ul>}
    {!!draft.files.length && <small>{draft.files.length} loose images will go into the current chapter.</small>}
    <footer className="chapter-import-footer">
      <small aria-live="polite">{selected.length} folders selected</small>
      <button type="button" className="button secondary" onClick={onCancel}>Cancel</button>
      <button type="button" className="button primary" disabled={!count || reading} onClick={() => onApply(selected)}>
        Import {count} {count === 1 ? 'page' : 'pages'}
      </button>
    </footer>
  </dialog>;
}
