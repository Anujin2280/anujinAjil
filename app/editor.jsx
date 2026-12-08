'use client';

import {useEffect, useMemo, useRef, useState} from 'react';
import {Circle, Image as KonvaImage, Layer, Line, Rect, Shape, Stage} from 'react-konva';
import {
  AlignCenter, AlignLeft, AlignRight, Archive, Check, ClipboardCheck, ArrowDownToLine, ArrowUpFromLine,
  ArrowLeftToLine, ArrowRightToLine, Bold, Brush, ChevronDown, ChevronLeft, ChevronRight, CircleHelp, Columns2, Crosshair, Expand,
  Eye, EyeOff, FileText, FolderOpen, Frame, Hand, ImagePlus, Layers, ListX, Maximize,
  MessageSquare, Minus, MousePointer2, Plus, Redo2, ScanLine, Sparkles, SquareDashed, Sticker, Trash2,
  Type, Undo2, UserRound, WandSparkles, X
} from 'lucide-react';
import {
  COMIC_FONT, DEFAULT_STROKE_WIDTH, DEFAULT_TEXT_SIZE, checkPageSeam, colorMode, enginePage, hexColor, loadComicFont, loadImage, makeRegion, needsSourceStyle, outlineSize, pageLettering, pageName, paintText, parseTranslations,
  readData, regionCorners, regionMatrix, regionTextSize, registerFont, renderPage, renderPageStack, safeName, textPalette, textSize, thumbnail, uid
} from './editor-utils';
import {brushStroke, rasterize} from './raster';
import {hostedWorkspace, loadWorkspace, saveWorkspace} from './workspace-storage';
import {largeProjectSize, readProjectFile, readProjectImage, streamProjectFile} from './project-file';
import {SignOutButton} from './session-controls';
import {fontEntries, installFont, mergeFonts, rememberFonts, removeStoredFont, storedFonts} from './font-library';
import {activeRegionOrder, applyPreviewOrder, chapterLines, chapterName, chapterOf, createTranslationPreview,
  insertReadingRegion, placeTranslations, reflowTranslations, storedTranslations} from './translation-flow';
import ImportPreview from './import-preview';
import QualityPanel from './quality-panel';
import ChapterImport from './chapter-import';
import {appendFolderGroups, droppedFolderSources, groupFolderImages, imageFile, readDroppedChapters} from './chapter-folders';
import {isManualRegion, regionKind, regionType, regionTypes} from './region-types';

const defaults = {
  textSize: DEFAULT_TEXT_SIZE, narrationTextSize: DEFAULT_TEXT_SIZE, otherTextSize: DEFAULT_TEXT_SIZE,
  font: 'Arial', narrationFont: 'Arial', otherFont: 'Arial', align: 'center', color: '#16161a', bold: true,
};
const tools = [
  ['select', 'Select', MousePointer2, 'V'],
  ['hand', 'Pan', Hand, 'H'],
  ['wand', 'Magic wand', WandSparkles, 'W'],
  ['brush', 'Brush erase', Brush, 'B'],
  ['heal', 'Healing brush', Crosshair, 'J'],
  ['region', 'Text region', Frame, 'T'],
  ['cleanup-box', 'Clean box', SquareDashed, 'N']
];
const emptyPage = {id: '', name: '', src: '', width: 1, height: 1, regions: []};
const noStickers = [];
const stickerFormats = 'image/png,image/jpeg,image/webp';
const fontKey = box => regionType(box).fontKey;
const fontGroups = Object.values(regionTypes);
const regionOptions = Object.entries(regionTypes).map(([kind, type]) => <option key={kind} value={kind}>{type.option}</option>);
const digits = value => String(value).padStart(2, '0');
const recentColorsKey = 'inkwell-recent-colors';
const useSourceTypography = {colorMode: 'source', textColorOverride: null, strokeColor: null, strokeWidth: null};
const manualTypography = {colorMode: 'manual', textColorOverride: null, autoFit: false};
const normalizeRecent = values => [...new Set(
  values.map(value => typeof value === 'string' ? hexColor(value) : null).filter(Boolean)
)].slice(0, 6);
const naturalOrder = (a, b) => a.localeCompare(b, undefined, {numeric: true});
const chapterFileKey = name => name.trim().normalize('NFC').toLowerCase();
const maxMergeImages = 3;
const mergeImageCount = page => Number.isSafeInteger(page.sourcePageCount) && page.sourcePageCount > 0 ? page.sourcePageCount : 1;
const totalMergeImages = pages => pages.reduce((count, page) => count + mergeImageCount(page), 0);
const emptyFolderDraft = {groups: [], files: [], message: ''};
function containsRegionCenter(bounds, box) {
  const x = box.x + box.w / 2, y = box.y + box.h / 2;
  return x > bounds.x && x < bounds.x + bounds.w && y > bounds.y && y < bounds.y + bounds.h;
}


function restoredStyle(saved) {
  const style = {...defaults, ...saved, narrationFont: saved?.narrationFont ?? saved?.font ?? defaults.narrationFont};
  if (!saved?.textSizeSet && saved?.textSize === 45) style.textSize = DEFAULT_TEXT_SIZE;
  style.narrationTextSize = textSize(saved?.narrationTextSize ?? style.textSize);
  style.otherTextSize = textSize(saved?.otherTextSize ?? style.textSize);
  return style;
}

function IconButton({icon: Icon, label, ...props}) {
  return <button type="button" className="icon-button" title={label} aria-label={label} {...props}><Icon size={17}/></button>;
}

function StickerImage({sticker, listening, onPick}) {
  const [image, setImage] = useState(null);
  useEffect(() => {
    let mounted = true;
    loadImage(sticker.src).then(element => {if (mounted) setImage(element);}).catch(() => {});
    return () => {mounted = false;};
  }, [sticker.src]);
  return <KonvaImage image={image} x={sticker.x} y={sticker.y} width={sticker.w} height={sticker.h}
    listening={listening} onMouseDown={onPick} onTouchStart={onPick}/>;
}

function resizeSticker(sticker, width, page) {
  const ratio = sticker.w / sticker.h;
  const limit = Math.min(page.width - sticker.x, (page.height - sticker.y) * ratio);
  const w = Math.min(limit, Math.max(Math.min(8, sticker.w), width));
  return {...sticker, w, h: w / ratio};
}

function ColorField({label, value, recent, onChange}) {
  const color = (typeof value === 'string' && hexColor(value)) || '#FFFFFF';
  const picker = useRef(null);
  const edited = useRef(false);
  const onPick = useRef(onChange);
  onPick.current = onChange;
  useEffect(() => {
    const field = picker.current;
    // The native picker fires many input events while being dragged.
    const accept = () => onPick.current(field.value.toUpperCase());
    field.addEventListener('change', accept);
    return () => field.removeEventListener('change', accept);
  }, [color]);

  function commit(event) {
    const field = event.currentTarget;
    const next = hexColor(field.value);
    field.value = next || color;
    if (next && edited.current) onChange(next);
    edited.current = false;
  }

  return <div>
    <span className="field-label">{label}</span>
    <div className="color-field">
      <input ref={picker} key={'picker-' + color} aria-label={label} type="color" defaultValue={color.toLowerCase()}/>
      <input aria-label={label + ' HEX'} type="text" inputMode="text" autoComplete="off" spellCheck={false}
        key={color} defaultValue={color} onChange={() => {edited.current = true;}} onBlur={commit}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            event.currentTarget.value = color;
            edited.current = false;
          }
          if (event.key === 'Enter' || event.key === 'Escape') {
            event.stopPropagation();
            event.currentTarget.blur();
          }
        }}/>
    </div>
    {recent.length > 0 && <div className="recent-colors" role="group" aria-label={'Recent ' + label.toLowerCase() + 's'}>
      {recent.map(recentColor => <button key={recentColor} type="button" title={recentColor}
        aria-label={'Use ' + recentColor + ' for ' + label.toLowerCase()} style={{backgroundColor: recentColor}}
        onClick={() => onChange(recentColor)}/>)}
    </div>}
  </div>;
}

export default function Editor({projectId, accountId, canManageAccounts}) {
  const storage = useMemo(() => projectId ? hostedWorkspace(projectId) : {load: loadWorkspace, save: saveWorkspace}, [projectId]);
  const savedMessage = projectId ? 'Saved online' : 'Saved on this device';
  const [pages, setPages] = useState([]);
  const [translations, setTranslations] = useState({});
  const [translationPreview, setTranslationPreview] = useState(null);
  const [folderDraft, setFolderDraft] = useState(null);
  const [readingFolders, setReadingFolders] = useState(false);
  const folderRead = useRef(null);
  const [qaChapter, setQaChapter] = useState(null);
  const [qaFilter, setQaFilter] = useState('all');
  const [reviewChapter, setReviewChapter] = useState(null);
  const [pendingReview, setPendingReview] = useState(true);
  const [translationLanguage, setTranslationLanguage] = useState('Mongolian');
  const [translationReady, setTranslationReady] = useState(false);
  const [recentColors, setRecentColors] = useState([]);
  const recentRef = useRef([]);
  const [current, setCurrent] = useState('');
  const [selected, setSelected] = useState(null);
  const [selectedSticker, setSelectedSticker] = useState(null);
  const [regionSelection, setRegionSelection] = useState(null);
  const [tool, setTool] = useState('select');
  const [newRegionKind, setNewRegionKind] = useState('bubble');
  const [tab, setTab] = useState('typography');
  const [style, setStyle] = useState(defaults);
  const [fonts, setFonts] = useState([]);
  const [title, setTitle] = useState('Untitled project');
  const [zoom, setZoom] = useState(100);
  const [pan, setPan] = useState({x: 0, y: 0});
  const [showOriginal, setShowOriginal] = useState(false);
  const [showRegions, setShowRegions] = useState(true);
  const [image, setImage] = useState(null);
  const [sourceImage, setSourceImage] = useState(null);
  const [strokePreview, setStrokePreview] = useState([]);
  const [draft, setDraft] = useState(null);
  const [bounds, setBounds] = useState({width: 700, height: 530});
  const [brushSize, setBrushSize] = useState(18);
  const [retouchScope, setRetouchScope] = useState('dialogue');
  const [areaKind, setAreaKind] = useState('narration');
  const [fillSelection, setFillSelection] = useState(false);
  const [pairAfter, setPairAfter] = useState(null);
  const [splitStart, setSplitStart] = useState(null);
  const [autoOnImport, setAutoOnImport] = useState(true);
  const [brushColor, setBrushColor] = useState('#ffffff');
  const [fontReview, setFontReview] = useState(null);
  const [fontManager, setFontManager] = useState(false);
  const [transfer, setTransfer] = useState(null);
  const [mergeSelection, setMergeSelection] = useState(null);
  const [dragPage, setDragPage] = useState(null);
  const [dropPage, setDropPage] = useState(null);
  const [busy, setBusy] = useState('Restoring workspace…');
  const [operationProgress, setOperationProgress] = useState(null);
  const [autosaveReady, setAutosaveReady] = useState(false);
  const [saveStatus, setSaveStatus] = useState('');
  const [toast, setToast] = useState('');
  const [menu, setMenu] = useState('');
  const [help, setHelp] = useState(false);
  const [past, setPast] = useState([]);
  const [future, setFuture] = useState([]);
  const viewport = useRef(null);
  const stage = useRef(null);
  const gesture = useRef(null);
  const actions = useRef({});
  const operation = useRef(null);
  const [canStop, setCanStop] = useState(false);
  const pageInput = useRef(null);
  const stickerInput = useRef(null);
  const fontInput = useRef(null);
  const translationInput = useRef(null);
  const projectInput = useRef(null);
  const pageURLs = useRef(new Map());
  const autosave = useRef({revision: null, pending: null, writing: false, initial: true});
  const persistenceRequested = useRef(false);

  const index = Math.max(0, pages.findIndex(item => item.id === current));
  const page = pages[index] || emptyPage;
  const chapter = chapterOf(page);
  const chapters = useMemo(() => [...new Set(pages.map(chapterOf))], [pages]);
  const chapterPages = useMemo(() => pages.filter(item => chapterOf(item) === chapter), [pages, chapter]);
  const chapterIndex = chapterPages.findIndex(item => item.id === page.id);
  const reviewPages = useMemo(() => pages.filter(item => reviewChapter === null || chapterOf(item) === reviewChapter), [pages, reviewChapter]);
  const stickers = page.stickers ?? noStickers;
  const sticker = stickers.find(item => item.id === selectedSticker);
  const hasPages = pages.length > 0;
  const comparing = hasPages && showOriginal;
  const mergePagesSelected = mergeSelection ? chapterPages.filter(item => mergeSelection.includes(item.id)) : [];
  const mergeCount = mergePagesSelected.length;
  const mergeImages = totalMergeImages(mergePagesSelected);
  const region = page.regions.find(item => item.id === selected);
  const manualRegion = isManualRegion(region);
  const activeStyle = region || style;
  const total = page.regions.length;
  const activeCount = page.regions.filter(item => item.active).length;
  const bulkSelecting = regionSelection?.page === page.id;
  const bulkCount = bulkSelecting ? page.regions.filter(box => regionSelection.ids.has(box.id)).length : 0;
  const waitingTranslations = useMemo(() => chapterLines(translations, chapter)
    .slice(activeRegionOrder(chapterPages).length).filter(Boolean).length, [chapter, chapterPages, translations]);
  const factor = Math.min((bounds.width - 40) / page.width, (bounds.height - 88) / page.height) * zoom / 100;
  const usableFactor = Math.max(.001, factor);
  const display = {width: page.width * usableFactor, height: page.height * usableFactor};
  const canvasStyle = {...display, transform: 'translate(' + pan.x + 'px,' + pan.y + 'px)'};
  const loaded = image?.src === page.src ? image.element : null;
  const sourceURL = page.original && page.original !== page.src && page.regions.some(needsSourceStyle) ? page.original : null;
  const original = sourceURL && sourceImage?.src === sourceURL ? sourceImage.element : null;
  const palette = useMemo(() => textPalette(loaded, original), [loaded, original]);
  const letter = useMemo(() => pageLettering(page, style, palette), [page, style, palette]);
  const layouts = useMemo(() => page.regions.map(box => letter(box, box.id === selected)), [page.regions, letter, selected]);
  const draftLayout = draft?.id && !draft.src ? letter(draft, true) : null;
  const selectedLayout = draftLayout?.box.id === selected ? draftLayout : layouts.find(layout => layout.box.id === selected);

  function keepImage(blob, key = uid()) {
    const remote = typeof blob === 'string';
    const url = remote ? blob : URL.createObjectURL(blob);
    pageURLs.current.set(url, {key, blob: remote ? null : blob});
    return url;
  }
  function workspaceSnapshot(project) {
    const blobs = new Map();
    const persistImage = url => {
      const image = pageURLs.current.get(url);
      if (!image) return url;
      blobs.set(image.key, image.blob);
      return image.key;
    };
    const used = new Set([...fontGroups.map(group => project.style[group.fontKey]),
      ...project.pages.flatMap(item => item.regions.map(box => box.font))]);
    const pages = project.pages.map(item => ({...item, src: persistImage(item.src), original: persistImage(item.original),
      stickers: item.stickers?.map(sticker => ({...sticker, src: persistImage(sticker.src)})),
    }));
    return {blobs, project: {...project, pages, fonts: project.fonts.filter(font => used.has(font.family))}};
  }
  useEffect(() => {
    const referenced = new Set();
    for (const list of [pages, ...past.map(entry => entry.pages), ...future.map(entry => entry.pages)]) {
      for (const item of list) {
        referenced.add(item.src);
        referenced.add(item.original);
        for (const sticker of item.stickers || []) referenced.add(sticker.src);
      }
    }
    for (const url of pageURLs.current.keys()) {
      if (!referenced.has(url)) {
        URL.revokeObjectURL(url);
        pageURLs.current.delete(url);
      }
    }
  }, [pages, past, future]);
  useEffect(() => {
    const urls = pageURLs.current;
    return () => {
      for (const url of urls.keys()) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);

  function beginOperation(message, trackProgress = false) {
    const controller = new AbortController();
    operation.current = controller;
    setCanStop(true);
    setOperationProgress(trackProgress ? 0 : null);
    setBusy(message);
    setToast('');
    return controller.signal;
  }
  function reportOperationProgress(signal, fraction) {
    if (signal.aborted || operation.current?.signal !== signal) return;
    const percent = Math.min(100, Math.floor(fraction * 100));
    setOperationProgress(previous => Math.max(previous ?? 0, percent));
  }
  function endOperation() {
    operation.current = null;
    setCanStop(false);
    setOperationProgress(null);
    setBusy('');
  }
  function stopOperation() {
    operation.current?.abort();
    setCanStop(false);
    setBusy('Stopping…');
  }
  function notify(message) { setToast(message); }
  useEffect(() => {
    if (tab !== 'review') return;
    const controller = new AbortController();
    fetch('/engine/health', {signal: controller.signal}).then(response => response.json()).then(data => {
      if (!controller.signal.aborted) setTranslationReady(data.translation_ready === true);
    }).catch(() => {
      if (!controller.signal.aborted) setTranslationReady(false);
    });
    return () => controller.abort();
  }, [tab]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(''), 4700);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(recentColorsKey));
      if (Array.isArray(saved)) {
        recentRef.current = normalizeRecent(saved);
        setRecentColors(recentRef.current);
      }
    } catch {}
  }, []);
  useEffect(() => {
    let mounted = true;
    async function restore() {
      try {
        const {record, blobs} = await storage.load();
        if (!mounted) return;
        const libraryFonts = await storedFonts(accountId).catch(() => []);
        const availableFonts = mergeFonts(libraryFonts, record?.fonts || []);
        const [registered] = await Promise.all([
          Promise.allSettled(availableFonts.map(registerFont)),
          loadComicFont().catch(() => {}),
        ]);
        if (!mounted) return;
        setFonts(availableFonts.filter((_, i) => registered[i].status === 'fulfilled'));
        if (record) {
          const urls = new Map();
          const restoreImage = key => {
            if (!blobs.has(key)) return key;
            if (!urls.has(key)) urls.set(key, keepImage(blobs.get(key), key));
            return urls.get(key);
          };
          setPages(record.pages.map(item => ({...item, src: restoreImage(item.src), original: restoreImage(item.original),
            stickers: item.stickers?.map(sticker => ({...sticker, src: restoreImage(sticker.src)})),
          })));
          setTitle(record.title);
          setStyle(restoredStyle(record.style));
          setTranslations(storedTranslations(record.translations));
          setCurrent(record.current);
          setSelected(record.selected);
          setAutoOnImport(record.autoOnImport ?? true);
          autosave.current.revision = record.revision;
          setSaveStatus(savedMessage);
        }
        setAutosaveReady(true);
      } catch (error) {
        if (mounted) {
          setSaveStatus('Autosave unavailable');
          if (projectId) notify(error.message);
        }
      } finally {
        if (mounted) setBusy('');
      }
    }
    restore();
    return () => {mounted = false;};
  }, [storage, accountId, projectId, savedMessage]);
  useEffect(() => {
    if (!projectId) return;
    const reload = event => {if (event.persisted) window.location.reload();};
    window.addEventListener('pageshow', reload);
    return () => window.removeEventListener('pageshow', reload);
  }, [projectId]);
  useEffect(() => {
    if (!autosaveReady) return;
    const writer = autosave.current;
    if (writer.initial) {
      writer.initial = false;
      return;
    }
    writer.pending = workspaceSnapshot({title, style, current, selected, autoOnImport, translations, pages, fonts});
    if (writer.writing) return;
    writer.writing = true;
    setSaveStatus('Saving…');
    async function flush() {
      try {
        while (writer.pending) {
          const snapshot = writer.pending;
          writer.pending = null;
          writer.revision = await storage.save(snapshot, writer.revision);
        }
        setSaveStatus(savedMessage);
      } catch (error) {
        writer.pending = null;
        setSaveStatus('Autosave failed');
        notify(error?.message || 'Could not save automatically. Use Save project to keep a copy.');
      } finally {writer.writing = false;}
    }
    writer.task = flush();
  }, [autosaveReady, pages, title, style, current, selected, autoOnImport, fonts, translations, storage, savedMessage]);
  useEffect(() => {
    if (projectId || !autosaveReady || !hasPages || persistenceRequested.current) return;
    persistenceRequested.current = true;
    navigator.storage?.persist?.().catch(() => {});
  }, [autosaveReady, hasPages, projectId]);
  useEffect(() => {
    if (!autosaveReady || saveStatus !== 'Saving…') return;
    const guard = event => {
      if (!autosave.current.writing && !autosave.current.pending) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [autosaveReady, saveStatus]);
  useEffect(() => {
    if (!transfer) return;
    return () => URL.revokeObjectURL(transfer.url);
  }, [transfer]);
  useEffect(() => {
    let live = true;
    if (!page.src) return;
    loadImage(page.src).then(element => {if (live) setImage({src: page.src, element});}).catch(() => {if (live) notify('The page could not be loaded.');});
    return () => {live = false;};
  }, [page.src]);
  useEffect(() => {
    if (!sourceURL) {
      setSourceImage(null);
      return;
    }
    let live = true;
    loadImage(sourceURL).then(element => {if (live) setSourceImage({src: sourceURL, element});})
      .catch(() => {if (live) setSourceImage(null);});
    return () => {live = false;};
  }, [sourceURL]);
  useEffect(() => {
    const node = viewport.current;
    const observer = new ResizeObserver(([entry]) => setBounds({width: entry.contentRect.width, height: entry.contentRect.height}));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const listener = event => {
      if (actions.current.busy || actions.current.translationPreview || actions.current.folderDraft) return;
      if (actions.current.fontManager) {if (event.key === 'Escape') setFontManager(false); return;}
      if (actions.current.isGuidedSplit && event.key === 'Escape') {
        actions.current.cancelGuidedSplit();
        return;
      }
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName) || event.target.isContentEditable) return;
      if (event.key === 'Escape') {setMenu(''); setHelp(false); setSelected(null); setSelectedSticker(null); setMergeSelection(null); setRegionSelection(null);}
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) actions.current.redo(); else actions.current.undo();
      } else if (!event.ctrlKey && !event.metaKey && !event.altKey) {
        const match = tools.find(item => item[3].toLowerCase() === event.key.toLowerCase());
        if (match) setTool(match[0]);
        if (event.key === 'Delete') actions.current.removeSelected();
        if (event.key === 'ArrowLeft') actions.current.step(-1);
        if (event.key === 'ArrowRight') actions.current.step(1);
      }
    };
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  function commit(next, nextTranslations = translations) {
    setPast(previous => [...previous.slice(-19), {pages, translations}]);
    setFuture([]);
    setPages(nextTranslations === translations ? reflowTranslations(pages, next, translations) : next);
    if (nextTranslations !== translations) setTranslations(nextTranslations);
  }
  function undo() {
    if (!past.length || busy) return;
    if (tool === 'split-bubble') cancelGuidedSplit();
    const snapshot = past.at(-1);
    setFuture([{pages, translations}, ...future]);
    setPages(snapshot.pages);
    setTranslations(snapshot.translations);
    setPast(past.slice(0, -1));
  }
  function redo() {
    if (!future.length || busy) return;
    if (tool === 'split-bubble') cancelGuidedSplit();
    setPast([...past, {pages, translations}]);
    setPages(future[0].pages);
    setTranslations(future[0].translations);
    setFuture(future.slice(1));
  }
  function updatePage(patch, nextTranslations) {
    if (patch.src) patch.aiChecked = false;
    commit(pages.map(item => item.id === page.id ? {...item, ...patch} : item), nextTranslations);
  }
  function editSticker(updated) {
    updatePage({stickers: stickers.map(item => item.id === updated.id ? updated : item)});
  }
  function selectSticker(id) {
    setSelectedSticker(id);
    setSelected(null);
    setRegionSelection(null);
    setTool('select');
    setTab('stickers');
  }
  function removeSticker(id) {
    updatePage({stickers: stickers.filter(item => item.id !== id)});
    if (selectedSticker === id) setSelectedSticker(null);
  }
  function editRegion(id, patch, target = page) {
    const box = target.regions.find(item => item.id === id);
    if (!box) return;
    const chapter = chapterOf(target);
    const savedLines = chapterLines(translations, chapter);
    const translationIndex = box.translationIndex;
    let nextTranslations = translations;
    if (typeof patch.text === 'string' && patch.text !== box.text) {
      patch = {...patch, reviewed: false};
      if (Number.isInteger(translationIndex) && translationIndex >= 0 && translationIndex < savedLines.length) {
        const updated = savedLines.slice();
        updated[translationIndex] = patch.text;
        nextTranslations = {...translations, [chapter]: updated};
      }
    }
    commit(pages.map(item => item.id === target.id
      ? {...item, regions: item.regions.map(region => region.id === id ? {...region, ...patch} : region)}
      : item), nextTranslations);
  }
  function changeRegionType(kind) {
    const patch = {kind, font: style[fontKey({kind})]};
    if (kind === 'other') Object.assign(patch, manualTypography);
    editRegion(region.id, patch);
  }
  function choosePage(target) {
    if (tool === 'split-bubble') cancelGuidedSplit();
    setPairAfter(null);
    setRegionSelection(null);
    setCurrent(target?.id || '');
    setSelected(null);
    setSelectedSticker(null);
    setPan({x: 0, y: 0});
    setZoom(100);
  }
  function step(direction) {
    const target = chapterPages[chapterIndex + direction];
    if (target) choosePage(target);
  }
  function movePage(id, targetIndex) {
    const origin = pages.findIndex(item => item.id === id);
    if (origin < 0 || targetIndex < 0 || targetIndex >= pages.length || origin === targetIndex || chapterOf(pages[origin]) !== chapterOf(pages[targetIndex])) return;
    const next = [...pages];
    const [item] = next.splice(origin, 1);
    next.splice(targetIndex, 0, item);
    commit(next);
    setCurrent(id);
    if (page.id !== id) {
      setSelected(null);
      setSelectedSticker(null);
    }
    notify('Moved ' + item.name + ' to page ' + (targetIndex + 1) + '.');
  }
  function selectMergePage(id) {
    if (mergeSelection.includes(id)) {
      setMergeSelection(mergeSelection.filter(value => value !== id));
    } else {
      const added = chapterPages.find(item => item.id === id);
      if (added && mergeImages + mergeImageCount(added) <= maxMergeImages) {
        setMergeSelection([...mergePagesSelected.map(item => item.id), id]);
      } else notify('A merge can contain up to 3 source images.');
    }
  }
  async function buildMergedPage(selectedPages, signal, onProgress) {
    const sourcePageCount = totalMergeImages(selectedPages);
    if (sourcePageCount > maxMergeImages) throw new Error('A merge can contain up to 3 source images.');
    const width = Math.max(...selectedPages.map(item => item.width));
    let height = 0;
    const layers = selectedPages.map(item => {
      const layer = {page: item, x: Math.floor((width - item.width) / 2), y: height};
      height += item.height;
      return layer;
    });
    const hasSeparateOriginal = selectedPages.some(item => item.original && item.original !== item.src);
    const rasterShare = hasSeparateOriginal ? .47 : .94;
    const raster = await renderPageStack(layers, width, height, false, signal, done => onProgress(done * rasterShare));
    const originalRaster = hasSeparateOriginal
      ? await renderPageStack(layers, width, height, true, signal, done => onProgress(.47 + .47 * done)) : null;
    signal.throwIfAborted();
    const src = keepImage(raster);
    const original = originalRaster ? keepImage(originalRaster) : src;
    const preview = await loadImage(src).then(thumbnail).catch(() => undefined);
    if (signal.aborted) {
      for (const url of new Set([src, original])) {URL.revokeObjectURL(url); pageURLs.current.delete(url);}
      signal.throwIfAborted();
    }
    return {
      id: uid(), chapter: chapterOf(selectedPages[0]),
      name: selectedPages[0].name.replace(/\.[^.]+$/, '') + '-merged.png',
      src, original, preview, width, height, sourcePageCount, aiChecked: false,
      regions: layers.flatMap(({page, x, y}) => page.regions.map(box => ({
        ...box, x: box.x + x, y: box.y + y,
        sourceBounds: box.sourceBounds ? {...box.sourceBounds, x: box.sourceBounds.x + x, y: box.sourceBounds.y + y} : null,
      }))),
      stickers: layers.flatMap(({page, x, y}) => (page.stickers || []).map(item => ({
        ...item, x: item.x + x, y: item.y + y,
      }))),
    };
  }
  async function mergePages() {
    if (busy || mergeCount < 2 || mergeImages > maxMergeImages) return;
    const selectedPages = mergePagesSelected;
    const signal = beginOperation('Merging pages vertically…', true);
    try {
      const merged = await buildMergedPage(selectedPages, signal, done => reportOperationProgress(signal, done));
      commit(pages.flatMap(item => item.id === selectedPages[0].id ? [merged] : mergeSelection.includes(item.id) ? [] : [item]));
      setMergeSelection(null);
      choosePage(merged);
      notify('Merged ' + selectedPages.length + ' pages in page order. Undo to restore them.');
    } catch (error) {notify(signal.aborted ? 'Merge stopped.' : 'Could not merge these pages. ' + error.message);}
    finally {endOperation();}
  }
  async function joinCutPages(source, targetIds, signal, onProgress) {
    const groups = new Map();
    for (const item of source) {
      const name = chapterOf(item);
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(item);
    }
    const relevant = [...groups.values()].filter(items => !targetIds || items.some(item => targetIds.has(item.id)));
    const possibleSeams = relevant.reduce((sum, items) => sum + items.length - 1, 0);
    const possibleRows = relevant.reduce((sum, items) => items.length > 1
      ? sum + items.reduce((rows, item) => rows + item.height, 0) : sum, 0);
    const replacements = new Map();
    const skipped = new Set();
    let checked = 0, mergedRows = 0, joined = 0;
    function reportMergeProgress(inFlightRows = 0) {
      onProgress(.65 * checked / Math.max(1, possibleSeams)
        + .35 * (mergedRows + inFlightRows) / Math.max(1, possibleRows));
    }
    try {
      for (const chapter of relevant) {
        const seams = new Map();
        async function continuesAt(index) {
          signal.throwIfAborted();
          if (!seams.has(index)) {
            setBusy('Checking page seams…');
            seams.set(index, await checkPageSeam(chapter[index], chapter[index + 1], signal));
            checked++;
            reportMergeProgress();
          }
          return seams.get(index);
        }
        for (let i = 0; i < chapter.length; i++) {
          signal.throwIfAborted();
          if (targetIds && !targetIds.has(chapter[i].id)) continue;
          let first = i, last = i;
          // Check this page's bottom edge first, then include any connected neighbors.
          while (last + 1 < chapter.length && await continuesAt(last)) last++;
          while (first > 0 && await continuesAt(first - 1)) first--;
          if (first === last) continue;
          const chain = chapter.slice(first, last + 1);
          if (totalMergeImages(chain) > maxMergeImages) {
            for (const part of chain) skipped.add(part.id);
            i = last;
            continue;
          }
          setBusy('Merging cut bubbles…');
          const rows = chain.reduce((sum, item) => sum + item.height, 0);
          const merged = await buildMergedPage(chain, signal, done => reportMergeProgress(rows * done));
          for (const part of chain) replacements.set(part.id, merged);
          mergedRows += rows;
          reportMergeProgress();
          joined += last - first;
          i = last;
        }
      }
      onProgress(1);
      return {replacements, joined, skipped};
    } catch (error) {
      return {replacements, joined, skipped, error};
    }
  }
  const mergeLimitNote = skipped => skipped.size ? ' Skipped connected pages exceeding the 3-image merge limit.' : '';
  function replaceMergedPages(source, replacements) {
    return [...new Set(source.map(item => replacements.get(item.id) || item))];
  }
  async function mergeCutPages() {
    if (busy || pages.length < 2) return;
    setMenu('');
    const signal = beginOperation('Checking page seams…', true);
    try {
      const {joined, replacements, skipped, error} = await joinCutPages(pages, null, signal, done => reportOperationProgress(signal, done));
      if (joined) {
        commit(replaceMergedPages(pages, replacements));
        if (replacements.has(page.id)) choosePage(replacements.get(page.id));
      }
      notify((joined ? 'Merged across ' + joined + ' page seam(s). Undo to restore the source pages.'
        : signal.aborted ? 'Merge stopped.' : !error && !skipped.size ? 'No cut bubbles found.' : '')
        + mergeLimitNote(skipped) + (error && !signal.aborted ? ' Could not finish checking seams. ' + error.message : ''));
    } finally {endOperation();}
  }
  function deletePage() {
    if (!hasPages) return;
    const next = pages.filter(item => item.id !== page.id);
    if (reviewChapter === chapter && chapterPages.length === 1) setReviewChapter(null);
    commit(next);
    choosePage(next[Math.min(index, next.length - 1)]);
    notify('Removed ' + page.name + '. Undo to restore it.');
  }
  function deleteAllPages() {
    if (!hasPages || busy || !window.confirm('Delete all ' + pages.length + ' pages?')) return;
    commit([]);
    choosePage();
    setMergeSelection(null);
    setReviewChapter(null);
    notify('Removed all ' + pages.length + ' pages. Undo to restore them.');
  }
  function removeRegion(id) {
    updatePage({regions: page.regions.filter(box => box.id !== id)});
    if (selected === id) {
      if (tool === 'split-bubble') cancelGuidedSplit();
      setSelected(null);
    }
  }
  function splitRegion(axis) {
    if (!region) return;
    const sideBySide = axis === 'columns';
    const size = sideBySide ? region.w : region.h;
    if (size < 24) return;
    const first = sideBySide ? {...region, w: size / 2, x: region.x + size / 2} : {...region, h: size / 2};
    const second = sideBySide ? {...region, w: size / 2} : {...region, h: size / 2, y: region.y + size / 2};
    updatePage({regions: page.regions.flatMap(box => box.id === region.id
      ? [{...first, sourceBounds: null}, {...second, id: uid(), text: '', translationIndex: null, reviewed: false, sourceBounds: null}] : [box])});
    setTool('select');
    setShowRegions(true);
  }
  function addSecondRegion() {
    if (!region) return;
    setPairAfter(region.id);
    setTool('region');
    setShowRegions(true);
    notify('Draw the second region.');
  }
  actions.current = {undo, redo, step, busy, fontManager, translationPreview, folderDraft,
    isGuidedSplit: tool === 'split-bubble', cancelGuidedSplit, removeSelected: () => {
    if (sticker) removeSticker(sticker.id);
    else if (region) removeRegion(region.id);
  }};
  function updateStyle(patch) {
    if (region) editRegion(region.id, patch);
    else setStyle(previous => ({...previous, ...patch}));
  }
  function rememberColor(color) {
    const next = normalizeRecent([color, ...recentRef.current]);
    recentRef.current = next;
    setRecentColors(next);
    try {localStorage.setItem(recentColorsKey, JSON.stringify(next));} catch {}
  }
  function matchAllRegions() {
    setStyle(previous => ({...previous, ...useSourceTypography}));
    commit(pages.map(item => ({...item, regions: item.regions.map(box => isManualRegion(box) ? box : {...box, ...useSourceTypography})})));
    notify('Matched original typography on all pages. Undo to restore region overrides.');
  }
  function toggleRegionChoice(id) {
    const ids = new Set(bulkSelecting ? regionSelection.ids : []);
    if (ids.has(id)) ids.delete(id);
    else ids.add(id);
    setRegionSelection({page: page.id, ids});
  }
  function activateChosenRegions() {
    if (!bulkCount) return;
    const ids = regionSelection.ids;
    if (page.regions.some(box => ids.has(box.id) && !box.active)) {
      updatePage({regions: page.regions.map(box => ids.has(box.id) && !box.active ? {...box, active: true} : box)});
    }
    setRegionSelection(null);
  }
  function setGroupFont(key, font) {
    if (key === 'otherFont' && manualRegion) {
      if (region.font !== font) editRegion(region.id, {font});
      return;
    }
    setStyle(previous => ({...previous, [key]: font}));
    if (key !== 'otherFont') {
      commit(pages.map(item => ({...item, regions: item.regions.map(box => fontKey(box) === key ? {...box, font} : box)})));
    }
  }
  function applyStyle() {
    const key = fontKey(region);
    const {align, color, bold, autoFit, textColorOverride, strokeColor, strokeWidth} = activeStyle;
    const patch = {align, color, bold, autoFit, colorMode: colorMode(activeStyle), textColorOverride, strokeColor, strokeWidth};
    setStyle(previous => ({...previous, ...patch}));
    commit(pages.map(item => ({...item, regions: item.regions.map(box => fontKey(box) === key ? {...box, ...patch, font: style[key]} : box)})));
    notify('Typography applied to ' + regionType(region).label.toLowerCase() + ' regions.');
  }
  async function deleteImportedFont(font) {
    setBusy('Removing font…');
    try {
      await removeStoredFont(font.family, accountId);
      const replaceFont = list => list.map(item => {
        if (!item.regions.some(box => box.font === font.family)) return item;
        return {...item, regions: item.regions.map(box => box.font === font.family ? {...box, font: defaults.font} : box)};
      });
      setPages(replaceFont);
      setPast(previous => previous.map(entry => ({...entry, pages: replaceFont(entry.pages)})));
      setFuture(previous => previous.map(entry => ({...entry, pages: replaceFont(entry.pages)})));
      setStyle(previous => ({...previous,
        font: previous.font === font.family ? defaults.font : previous.font,
        narrationFont: previous.narrationFont === font.family ? defaults.narrationFont : previous.narrationFont,
        otherFont: previous.otherFont === font.family ? defaults.otherFont : previous.otherFont}));
      setFonts(previous => previous.filter(item => item.family !== font.family));
      notify(font.label + ' removed.');
    } catch {notify('Could not remove the font from your browser library.');}
    finally {setBusy('');}
  }
  function cancelGuidedSplit() {
    setSplitStart(null);
    setTool('select');
  }
  function beginGuidedSplit() {
    setPairAfter(null);
    setRegionSelection(null);
    setSplitStart(null);
    setTool('split-bubble');
    setShowRegions(true);
  }
  async function detectBubblePlacement({splitLinked = false, centers} = {}) {
    if (!region || regionKind(region) !== 'bubble' || busy) return;
    const signal = beginOperation(centers ? 'Fitting two bubble regions…'
      : splitLinked ? 'Finding linked bubble lobes…' : 'Finding the bubble center…');
    try {
      const source = await fetch(page.original || page.src, {signal});
      if (!source.ok) throw new Error('Could not read the original page.');
      const data = new FormData();
      data.append('file', await source.blob(), page.name);
      const neighbors = page.regions.filter(box => box.id !== region.id && box.active && regionKind(box) === 'bubble')
        .slice(0, 500).map(box => ({x: box.x + box.w / 2, y: box.y + box.h / 2}));
      data.append('selection', JSON.stringify({
        start: {x: region.x, y: region.y}, end: {x: region.x + region.w, y: region.y + region.h},
        neighbors, split_linked: splitLinked, centers
      }));
      const result = await enginePage('bubble-placement', data, signal);
      signal.throwIfAborted();
      if (splitLinked || centers) {
        const placements = result.regions || [];
        if (placements.length !== 2) {
          notify(centers ? 'Choose two points farther inside the bubble outlines.'
            : 'Two linked lobes were not detected. Use Split with two clicks or draw a second region.');
          return;
        }
        const otherBoxes = page.regions.filter(box => box.id !== region.id && box.active);
        if (placements.some(placement => otherBoxes.some(box =>
          containsRegionCenter(box, placement) || containsRegionCenter(placement, box)))) {
          notify('Another active region already covers one of these lobes.');
          return;
        }
        const fixedBox = centers ? {autoFit: false, rotation: 0, skew: 0} : {};
        const first = {...region, ...placements[0], ...fixedBox, sourceBounds: null, reviewed: false};
        const second = {...first, ...placements[1], id: uid(), text: '', translationIndex: null};
        updatePage({regions: page.regions.flatMap(box => box.id === region.id ? [first, second] : [box])});
        if (centers) cancelGuidedSplit();
        setShowRegions(true);
        notify('Placed two separate regions. Undo restores the original region.');
      } else if (result.region) {
        editRegion(region.id, {...result.region, align: 'center'});
        notify('Text centered inside the bubble.');
      } else {
        editRegion(region.id, {align: 'center'});
        notify('Text centered in the current region. No bubble boundary was detected.');
      }
    } catch (error) {notify(signal.aborted ? 'Operation stopped.' : error.message);}
    finally {endOperation();}
  }
  async function reviewFonts(files) {
    if (!files.length || busy) return;
    setBusy('Reading font files…');
    try {
      const entries = await fontEntries(files);
      if (!entries.length) {
        notify('No TTF, OTF, WOFF or WOFF2 fonts found.');
      } else if (entries.length === 1) {
        await importFonts(entries);
      } else {
        setFontReview({entries, selected: new Set(entries.map((_, i) => i))});
      }
    } catch {notify('Could not read the font archive. Choose a ZIP or individual fonts.');}
    finally {setBusy('');}
  }
  async function importFonts(entries) {
    if (!entries.length) return;
    setFontReview(null);
    setBusy('Installing fonts…');
    const known = new Map(fonts.map(font => [font.family, font]));
    const imported = [];
    let skipped = 0;
    for (const entry of entries) {
      try {
        const font = await installFont(entry, known);
        if (!imported.some(item => item.family === font.family)) imported.push(font);
      } catch {skipped++;}
    }
    if (imported.length) {
      setFonts(previous => mergeFonts(previous, imported));
      const key = !manualRegion && areaKind === 'narration' && tool === 'cleanup-box' ? 'narrationFont' : fontKey(region);
      if (entries.length === 1) setGroupFont(key, imported[0].family);
      let persistent = true;
      try {await rememberFonts(imported, accountId);}
      catch {persistent = false;}
      const label = fontGroups.find(group => group.fontKey === key).label.toLowerCase();
      const target = key === 'otherFont' ? 'the selected Other region' : label + ' regions';
      notify((entries.length === 1 ? imported[0].label + ' applied to ' + target + '.' :
        imported.length + (imported.length === 1 ? ' font added to Font family.' : ' fonts added to Font family.')) + (skipped ? ' ' + skipped + ' unreadable.' : '') +
        (persistent ? '' : ' Save the project to keep these fonts.'));
    } else notify('No valid fonts could be loaded.');
    setBusy('');
  }
  async function addStickers(files) {
    if (!files.length || !hasPages || busy) return;
    const signal = beginOperation('Importing stickers…');
    const added = [];
    try {
      for (const file of files) {
        if (signal.aborted) break;
        const src = keepImage(file);
        try {
          const source = await loadImage(src);
          signal.throwIfAborted();
          const scale = Math.min(1, page.width * .25 / source.naturalWidth, page.height * .25 / source.naturalHeight);
          const w = source.naturalWidth * scale, h = source.naturalHeight * scale;
          const offset = added.length * 12;
          added.push({id: uid(), name: file.name, src, w, h,
            x: Math.min(page.width - w, (page.width - w) / 2 + offset),
            y: Math.min(page.height - h, (page.height - h) / 2 + offset),
          });
        } catch {
          URL.revokeObjectURL(src);
          pageURLs.current.delete(src);
        }
      }
      if (added.length) {
        updatePage({stickers: [...stickers, ...added]});
        selectSticker(added.at(-1).id);
        notify('Added ' + added.length + (added.length === 1 ? ' sticker.' : ' stickers.') +
          (files.length > added.length && !signal.aborted ? ' Some images could not be opened.' : ''));
      } else notify(signal.aborted ? 'Sticker import stopped.' : 'No stickers could be opened.');
    } finally {endOperation();}
  }
  function cancelFolderImport() {
    folderRead.current?.abort();
    folderRead.current = null;
    setReadingFolders(false);
    setFolderDraft(null);
  }
  function queueFolderPick(files) {
    const incoming = groupFolderImages(files.map(file => ({file, path: file.webkitRelativePath || file.name})));
    setFolderDraft(draft => draft && {...draft,
      groups: appendFolderGroups(draft.groups, incoming),
      message: incoming.length ? '' : 'This folder contains no supported images.'});
  }
  async function dropPages(event) {
    event.preventDefault();
    if (busy || translationPreview || folderRead.current) return;
    const {folders, files} = droppedFolderSources(event.dataTransfer);
    if (!folders.length) {
      if (folderDraft && files.length) setFolderDraft(draft => ({...draft, files: [...draft.files, ...files]}));
      else if (!folderDraft) addPages(files);
      return;
    }
    const controller = new AbortController();
    folderRead.current = controller;
    setFolderDraft(draft => draft || emptyFolderDraft);
    setReadingFolders(true);
    try {
      const {groups, skipped} = await readDroppedChapters(folders, controller.signal);
      controller.signal.throwIfAborted();
      setFolderDraft(draft => draft && {...draft,
        groups: appendFolderGroups(draft.groups, groups), files: [...draft.files, ...files],
        message: skipped.length ? 'Could not read images from ' + skipped.join(', ') + '.' : ''});
    } catch {
      if (!controller.signal.aborted) notify('Could not read the dropped folders.');
    } finally {
      if (folderRead.current === controller) {
        folderRead.current = null;
        setReadingFolders(false);
      }
    }
  }
  function importFolderSelection(groups) {
    const files = [...folderDraft.files];
    const assignments = new Map();
    for (const {chapter, pages} of groups) {
      for (const {file, path} of pages) {
        files.push(file);
        assignments.set(file, {chapter, path});
      }
    }
    cancelFolderImport();
    addPages(files, assignments);
  }
  async function addPages(files, folders) {
    files = files.filter(imageFile);
    if (!files.length || busy || translationPreview) return;
    const signal = beginOperation('Importing pages…', true);
    const added = [];
    const targetChapter = file => folders?.get(file)?.chapter ?? chapter;
    const path = file => folders?.get(file)?.path ?? file.name;
    const sorted = files.sort((a, b) => naturalOrder(targetChapter(a), targetChapter(b)) || naturalOrder(path(a), path(b)));
    const mergeEnd = autoOnImport ? .45 : 1;
    for (const [i, file] of sorted.entries()) {
      if (signal.aborted) break;
      const url = keepImage(file);
      try {
        const source = await loadImage(url);
        signal.throwIfAborted();
        added.push({id: uid(), name: file.name, chapter: targetChapter(file), src: url, original: url,
          preview: thumbnail(source), width: source.naturalWidth, height: source.naturalHeight, regions: []});
      } catch {
        URL.revokeObjectURL(url);
        pageURLs.current.delete(url);
      }
      reportOperationProgress(signal, .18 * (i + 1) / sorted.length);
    }
    if (added.length) {
      const imported = [...pages, ...added];
      const ids = new Set(added.map(item => item.id));
      const {replacements, joined, skipped, error} = await joinCutPages(imported, ids, signal,
        done => reportOperationProgress(signal, .18 + (mergeEnd - .18) * done));
      const merged = reflowTranslations(pages, replaceMergedPages(imported, replacements), translations);
      const affected = new Set(added.map(item => replacements.get(item.id)?.id || item.id));
      const targets = merged.filter(item => affected.has(item.id));
      if (joined) {
        setPast(previous => [...previous.slice(-18), {pages, translations},
          {pages: reflowTranslations(pages, imported, translations), translations}]);
        setFuture([]);
        setPages(merged);
      } else commit(imported);
      choosePage(targets[0]);
      const note = (added.length < files.length && !signal.aborted ? ' Some files could not be read.' : '')
        + (joined ? ' Merged across ' + joined + ' page seam(s).' : '') + mergeLimitNote(skipped)
        + (error && !signal.aborted ? ' Could not complete seam checks. ' + error.message : '');
      const cleanable = targets.filter(item => !skipped.has(item.id));
      if (autoOnImport && cleanable.length && !error && !signal.aborted) await cleanPages(cleanable, merged, note, signal, true, mergeEnd);
      else {
        endOperation();
        notify(signal.aborted ? 'Import stopped. Kept ' + added.length + ' pages.' : 'Imported ' + added.length + ' pages.' + note);
      }
    } else {
      notify(signal.aborted ? 'Import stopped.' : 'No supported image files could be read.');
      endOperation();
    }
  }
  async function pageForm(item, includeReference = true, signal) {
    const data = new FormData();
    const source = await fetch(item.src, {signal});
    if (!source.ok) throw new Error('Could not read the page image.');
    data.append('file', await source.blob(), item.name);
    if (includeReference && item.original && item.original !== item.src) {
      const reference = await fetch(item.original, {signal});
      if (!reference.ok) throw new Error('Could not read the original page.');
      data.append('reference', await reference.blob(), item.name);
    }
    return data;
  }
  async function autoClean(all, recheck = false) {
    if (busy || !hasPages) return;
    setMenu('');
    const targets = all ? pages.filter(item => recheck || !item.aiChecked) : [page];
    if (!targets.length) {
      notify('All pages have already been checked. Use AI Clean to recheck the current page.');
      return;
    }
    const signal = beginOperation('Checking page seams before cleanup…', true);
    const mergeEnd = .35;
    const {joined, replacements, skipped, error} = await joinCutPages(pages, new Set(targets.map(item => item.id)),
      signal, done => reportOperationProgress(signal, mergeEnd * done));
    const merged = joined ? reflowTranslations(pages, replaceMergedPages(pages, replacements), translations) : pages;
    const note = (joined ? ' Merged across ' + joined + ' page seam(s).' : '') + mergeLimitNote(skipped);
    if (joined) {
      commit(merged);
      if (replacements.has(page.id)) choosePage(replacements.get(page.id));
    }
    if (error || signal.aborted) {
      endOperation();
      notify((signal.aborted ? 'Cleanup stopped during seam checks.' : 'Cleanup paused because seam checks failed. ' + error.message) + note);
      return;
    }
    const ids = new Set(targets.filter(item => !skipped.has(item.id)).map(item => replacements.get(item.id)?.id || item.id));
    if (!ids.size) {
      endOperation();
      notify(note.trim());
      return;
    }
    await cleanPages(merged.filter(item => ids.has(item.id)), merged, note, signal, !joined, mergeEnd);
  }
  async function cleanPages(targets, sourcePages, note, signal, recordUndo, startProgress) {
    const results = new Map();
    let failures = 0, found = 0, recognized = 0, firstError = '';
    let recorded = !recordUndo;
    const report = pagesDone => reportOperationProgress(signal, startProgress + (1 - startProgress) * pagesDone / targets.length);
    for (const [i, item] of targets.entries()) {
      if (signal.aborted) break;
      setBusy('AI cleaning · ' + (i + 1) + '/' + targets.length);
      try {
        const data = await pageForm(item, true, signal);
        const protectedRegions = item.regions.filter(isManualRegion).map(box => [
          Math.max(0, Math.floor(box.x)), Math.max(0, Math.floor(box.y)),
          Math.ceil(box.x + box.w), Math.ceil(box.y + box.h),
        ]);
        if (protectedRegions.length) data.append('protected_regions', JSON.stringify(protectedRegions));
        const result = await enginePage('clean', data, signal, done => report(i + done));
        signal.throwIfAborted();
        const more = result.regions.filter(box => !item.regions.some(existing =>
          containsRegionCenter(existing, box) || (box.linkedBounds && containsRegionCenter(box.linkedBounds, existing))));
        const added = more.map(({linkedBounds, ...box}) =>
          makeRegion(box, {...style, ...useSourceTypography, font: style[fontKey(box)]}));
        if (result.image || added.length) {
          results.set(item.id, {...item, src: result.image ? keepImage(result.image) : item.src,
            original: item.original || item.src, preview: result.preview || item.preview, aiChecked: true,
            regions: item.regions.length
              ? added.reduce(insertReadingRegion, item.regions)
              : added});
          if (!recorded) {
            setPast(previous => [...previous.slice(-19), {pages: sourcePages, translations}]);
            setFuture([]);
            recorded = true;
          }
          if (result.image) found += result.regions.length;
          else recognized += added.length;
        } else results.set(item.id, {...item, aiChecked: true});
        const next = sourcePages.map(entry => results.get(entry.id) || entry);
        setPages(reflowTranslations(sourcePages, next, translations));
      } catch (error) {
        if (signal.aborted) break;
        failures++; firstError ||= error.message;
      }
      report(i + 1);
    }
    endOperation();
    if (signal.aborted) {notify('Cleanup stopped. Kept ' + results.size + ' completed pages.' + note); return;}
    const summary = [found ? 'Cleaned ' + found + ' text region(s).' : '',
      recognized ? 'Placed ' + recognized + ' region(s) in empty bubbles.' : ''].filter(Boolean).join(' ');
    notify((summary || (failures === targets.length ? 'AI cleanup failed.' : 'No new text regions found.'))
      + (failures ? ' ' + failures + ' failed · ' + firstError : '') + note);
  }
  async function importText(files) {
    if (!files.length || busy || translationPreview) return;
    setBusy('Reading translations…');
    const incoming = [];
    const problems = [];
    const destinations = new Map();
    for (const file of files) {
      const key = chapterFileKey(file.name.replace(/\.[^.]+$/, ''));
      const matches = files.length === 1 ? [chapter] : chapters.filter(name =>
        chapterFileKey(chapterName(name).split('/').at(-1)) === key);
      if (matches.length !== 1) {
        problems.push(file.name + ' (no unique chapter)');
        continue;
      }
      const target = matches[0];
      const matchingFiles = destinations.get(target) || [];
      destinations.set(target, [...matchingFiles, file]);
    }
    try {
      for (const [target, matchingFiles] of destinations) {
        if (matchingFiles.length > 1) {
          problems.push(chapterName(target) + ' (multiple files)');
          continue;
        }
        const [file] = matchingFiles;
        try {
          const lines = parseTranslations(file, await file.text());
          if (!lines.length) throw new Error('no translations');
          incoming.push(createTranslationPreview(pages, target, file.name, lines));
        } catch (error) {problems.push(file.name + ' (' + error.message + ')');}
      }
      if (incoming.length) setTranslationPreview({incoming, problems});
      else notify('No translations imported. ' + problems.join(', '));
    } finally {setBusy('');}
  }
  function applyTranslationImport(entries) {
    let updated = pages, placed = 0, waiting = 0;
    const linesByChapter = {...translations};
    for (const entry of entries) {
      updated = applyPreviewOrder(updated, entry.slots);
      updated = placeTranslations(updated, entry.chapter, entry.lines, style);
      linesByChapter[entry.chapter] = entry.lines;
      placed += entry.lines.slice(0, entry.slots.length).filter(Boolean).length;
      waiting += entry.lines.slice(entry.slots.length).filter(Boolean).length;
    }
    commit(updated, linesByChapter);
    setTranslationPreview(null);
    notify('Placed ' + placed + ' translations in ' + entries.length + ' chapter(s).'
      + (waiting ? ' ' + waiting + ' waiting for regions.' : ''));
  }
  async function translateChapters() {
    const language = translationLanguage.trim();
    if (busy || !translationReady || !language) return;
    const targets = reviewPages.filter(item => item.regions.some(box => box.active && !box.text?.trim()));
    if (!targets.length) return;
    const signal = beginOperation('Translating chapters…');
    const changes = new Map();
    const nextTranslations = {...translations};
    let count = 0, failed = 0, firstError = '';
    try {
      for (const [i, item] of targets.entries()) {
        if (signal.aborted) break;
        setBusy('Translating page ' + (i + 1) + '/' + targets.length + ' · ' + chapterName(chapterOf(item)));
        try {
          const chapter = chapterOf(item);
          const response = await fetch(item.original || item.src, {signal});
          if (!response.ok) throw new Error('Could not open ' + item.name + '.');
          const source = await response.blob();
          const candidates = item.regions.filter(box => box.active && !box.text?.trim()).flatMap(box => {
            const rect = box.sourceBounds || box;
            const bounds = [Math.max(0, Math.floor(rect.x)), Math.max(0, Math.floor(rect.y)),
              Math.min(item.width, Math.ceil(rect.x + rect.w)), Math.min(item.height, Math.ceil(rect.y + rect.h))];
            return bounds[0] < bounds[2] && bounds[1] < bounds[3] ? [{box, bounds}] : [];
          });
          const translated = new Map();
          for (let offset = 0; offset < candidates.length; offset += 8) {
            signal.throwIfAborted();
            const batch = candidates.slice(offset, offset + 8);
            const form = new FormData();
            form.append('file', source, item.name);
            form.append('regions', JSON.stringify(batch.map(({bounds}) => bounds)));
            form.append('language', language);
            const result = await enginePage('translate', form, signal);
            signal.throwIfAborted();
            batch.forEach(({box}, index) => {
              const text = result.translations[index];
              if (!text) return;
              translated.set(box.id, {...box, text, reviewed: false});
              count++;
              const lines = chapterLines(nextTranslations, chapter);
              if (Number.isInteger(box.translationIndex) && box.translationIndex >= 0 && box.translationIndex < lines.length) {
                if (lines === translations[chapter]) nextTranslations[chapter] = [...lines];
                nextTranslations[chapter][box.translationIndex] = text;
              }
            });
            if (translated.size) changes.set(item.id, {...item, regions: item.regions.map(box => translated.get(box.id) || box)});
          }
        } catch (error) {
          if (signal.aborted) break;
          failed++;
          firstError ||= error.message;
        }
      }
      if (changes.size) commit(pages.map(item => changes.get(item.id) || item), nextTranslations);
      notify((signal.aborted ? 'Translation stopped. ' : '') + count + ' drafts ready to review.'
        + (failed ? ' ' + failed + ' page(s) could not finish. ' + firstError : ''));
    } finally {endOperation();}
  }
  async function saveProject() {
    setMenu('');
    const signal = beginOperation('Saving project…');
    try {
      const used = new Set([...fontGroups.map(group => style[group.fontKey]), ...pages.flatMap(item => item.regions.map(region => region.font))]);
      const projectFonts = fonts.filter(font => used.has(font.family));
      const header = JSON.stringify({version: 1, title, style, fonts: projectFonts, translations});
      const parts = [header.slice(0, -1), ',"pages":['];
      const persistentImage = async url => url.startsWith('data:') ? url : readData(await (await fetch(url, {signal})).blob());
      for (const [i, item] of pages.entries()) {
        signal.throwIfAborted();
        setBusy('Saving project · ' + (i + 1) + '/' + pages.length);
        const src = await persistentImage(item.src);
        const original = item.original && item.original !== item.src ? await persistentImage(item.original) : undefined;
        const stickers = await Promise.all((item.stickers || []).map(async sticker => ({
          ...sticker, src: await persistentImage(sticker.src),
        })));
        parts.push(i ? ',' : '', JSON.stringify({...item, src, original, stickers}));
      }
      const blob = new Blob([...parts, ']}'], {type: 'application/json'});
      signal.throwIfAborted();
      prepareDownload(blob, safeName(title) + '.inkwell.json');
    } catch {notify(signal.aborted ? 'Save stopped.' : 'Could not save the project.');}
    finally {endOperation();}
  }
  async function openProject(file) {
    if (!file || busy) return;
    const signal = beginOperation('Opening project…', true);
    const existingURLs = new Set(pageURLs.current.keys());
    const staged = [];
    const large = file.size > largeProjectSize;
    const uploadAsRead = large && !!storage.stageImage;

    async function restoreImage(value, label) {
      signal.throwIfAborted();
      const blob = readProjectImage(value, label);
      if (!uploadAsRead) return keepImage(blob);
      const key = uid();
      staged.push(key);
      return keepImage(await storage.stageImage(key, blob, signal), key);
    }

    async function restorePage(item, index) {
      await new Promise(resolve => setTimeout(resolve, 0));
      signal.throwIfAborted();
      const label = item?.name || `Page ${index + 1}`;
      if (!item || typeof item.id !== 'string' || !item.id || typeof item.name !== 'string' ||
          !Number.isFinite(item.width) || !Number.isFinite(item.height) || item.width <= 0 || item.height <= 0 ||
          !Array.isArray(item.regions) || item.regions.some(region => !region || typeof region !== 'object' || Array.isArray(region)) ||
          (item.stickers != null && !Array.isArray(item.stickers))) {
        throw new Error(`${label} has invalid project data.`);
      }
      const src = await restoreImage(item.src, label);
      const original = item.original && item.original !== item.src
        ? await restoreImage(item.original, `Original image for ${label}`) : src;
      const stickers = [];
      for (const sticker of item.stickers || []) {
        if (!sticker?.id || typeof sticker.name !== 'string' ||
            ![sticker.x, sticker.y, sticker.w, sticker.h].every(Number.isFinite) || sticker.w <= 0 || sticker.h <= 0) {
          throw new Error(`${label} has an invalid sticker.`);
        }
        stickers.push({...sticker, src: await restoreImage(sticker.src, `Sticker ${sticker.name} on ${label}`)});
      }
      return {...item, src, original, stickers};
    }

    try {
      const report = fraction => reportOperationProgress(signal, 0.9 * fraction);
      const project = large ? await streamProjectFile(file, restorePage, signal, report) : await readProjectFile(file);
      const restored = large ? project.pages : [];
      if (!large) {
        for (const [index, item] of project.pages.entries()) {
          restored.push(await restorePage(item, index));
          report((index + 1) / project.pages.length);
        }
      }
      const savedFonts = Array.isArray(project.fonts) ? project.fonts : [];
      const embeddedFonts = savedFonts.filter(font => typeof font?.family === 'string' && font.family.trim() &&
        typeof font.data === 'string' && /^data:[^,"\\\r\n]*,[^"\\\r\n]+$/i.test(font.data));
      const registered = await Promise.allSettled(embeddedFonts.map(registerFont));
      signal.throwIfAborted();
      const nextTitle = typeof project.title === 'string' && project.title.trim() ? project.title : 'Untitled project';
      const nextStyle = restoredStyle(project.style);
      const nextTranslations = storedTranslations(project.translations);
      const nextFonts = mergeFonts(fonts, embeddedFonts);
      if (uploadAsRead) {
        const writer = autosave.current;
        await writer.task;
        signal.throwIfAborted();
        setCanStop(false);
        setBusy('Saving imported project…');
        writer.revision = await storage.save(workspaceSnapshot({title: nextTitle, style: nextStyle,
          translations: nextTranslations, pages: restored, fonts: nextFonts, current: restored[0]?.id || '',
          selected: null, autoOnImport}), writer.revision);
        writer.initial = true;
        staged.length = 0;
        setSaveStatus(savedMessage);
      }
      setFonts(nextFonts);
      setStyle(nextStyle);
      setTranslations(nextTranslations);
      setTitle(nextTitle);
      setPages(restored);
      setReviewChapter(null);
      setQaChapter(null);
      setQaFilter('all');
      setMergeSelection(null);
      setPast([]);
      setFuture([]);
      choosePage(restored[0]);
      const unavailable = savedFonts.length - registered.filter(result => result.status === 'fulfilled').length;
      notify(unavailable ? `Project opened. ${unavailable} embedded font(s) could not be loaded.` : 'Project opened.');
    } catch (error) {
      if (staged.length) await storage.discardImages(staged).catch(() => {});
      for (const url of pageURLs.current.keys()) {
        if (!existingURLs.has(url)) {
          URL.revokeObjectURL(url);
          pageURLs.current.delete(url);
        }
      }
      notify(signal.aborted ? 'Opening project stopped.' : error.message || 'Could not open this Inkwell project.');
    }
    finally {endOperation();}
  }
  function prepareDownload(blob, filename) {
    setTransfer({url: URL.createObjectURL(blob), filename, size: blob.size});
    setMenu('');
  }

  async function exportImages(scope) {
    if (!hasPages || busy) return;
    setMenu('');
    setTransfer(null);
    const singlePage = scope === 'page';
    const exportingPages = scope === 'chapter' ? chapterPages : pages;
    const signal = beginOperation(singlePage ? 'Exporting PNG…' : 'Building ZIP…');
    const padding = Math.max(3, String(Math.max(...chapters.map(name => pages.filter(item => chapterOf(item) === name).length))).length);
    let exporting = page.name;
    try {
      if (singlePage) {
        const output = await renderPage(page, signal, style);
        signal.throwIfAborted();
        prepareDownload(output, pageName(page, chapterIndex, padding));
      }
      else {
        const {BlobReader, BlobWriter, ZipWriter} = await import('@zip.js/zip.js');
        const zip = new ZipWriter(new BlobWriter('application/zip'), {level: 0, useWebWorkers: false});
        const numbered = new Map();
        for (const [i, item] of exportingPages.entries()) {
          signal.throwIfAborted();
          exporting = item.name;
          setBusy('Exporting pages · ' + (i + 1) + '/' + exportingPages.length);
          const chapter = chapterOf(item);
          const index = numbered.get(chapter) || 0;
          const folder = scope === 'all' && (chapter || chapters.length > 1)
            ? digits(chapters.indexOf(chapter) + 1) + '-' + safeName(chapterName(chapter)) + '/' : '';
          await zip.add(folder + pageName(item, index, padding), new BlobReader(await renderPage(item, signal, style)), {signal});
          numbered.set(chapter, index + 1);
        }
        signal.throwIfAborted();
        const output = await zip.close();
        signal.throwIfAborted();
        prepareDownload(output, safeName(scope === 'chapter' ? chapterName(chapter) : title) + '.zip');
      }
    } catch (error) {
      notify(signal.aborted ? 'Export stopped.' : 'Export failed for ' + exporting + '. ' + error.message);
    } finally {endOperation();}
  }

  function point() {
    const p = stage.current?.getPointerPosition();
    if (!p) return null;
    return {x: Math.max(0, Math.min(page.width - 1, p.x / usableFactor)), y: Math.max(0, Math.min(page.height - 1, p.y / usableFactor))};
  }
  function regionGesture(event, box, corner) {
    if (busy || tool !== 'select') return;
    event.cancelBubble = true;
    if (bulkSelecting) {
      toggleRegionChoice(box.id);
      return;
    }
    setSelected(box.id);
    setSelectedSticker(null);
    setTab('typography');
    const anchor = page.regions.find(item => item.id === box.id);
    gesture.current = {kind: corner ? 'resize' : 'move', start: point(), box: corner ? box : anchor, corner};
  }
  function stickerGesture(event, item, resize = false) {
    if (tool !== 'select' || busy || bulkSelecting) return;
    event.cancelBubble = true;
    const start = point();
    if (!start) return;
    selectSticker(item.id);
    gesture.current = {kind: resize ? 'resize-sticker' : 'move-sticker', start, box: item};
  }
  function start(event) {
    if (busy || gesture.current || !loaded) return;
    const p = point();
    if (!p) return;
    if (tool === 'split-bubble') {
      if (!region || (event.evt.button != null && event.evt.button !== 0) || event.evt.touches?.length > 1) return;
      if (!splitStart) setSplitStart(p);
      else if (Math.hypot(p.x - splitStart.x, p.y - splitStart.y) < 12) {
        notify('Choose a second center farther from the first.');
      } else {
        setSplitStart(null);
        detectBubblePlacement({centers: [splitStart, p]});
      }
      return;
    }
    if (tool === 'select') {setSelected(null); setSelectedSticker(null); return;}
    if (tool === 'hand') {
      gesture.current = {kind: 'pan', x: (event.evt.touches?.[0] || event.evt).clientX - pan.x, y: (event.evt.touches?.[0] || event.evt).clientY - pan.y};
      return;
    }
    if (tool === 'region' || tool === 'cleanup-box') {gesture.current = {kind: tool, start: p}; return;}
    if (tool === 'wand') {
      applyRetouch(tool, [p]);
      return;
    }
    gesture.current = {kind: tool, points: [p]};
    setStrokePreview([p]);
  }
  async function applyRetouch(mode, points) {
    setToast('');
    const signal = beginOperation(mode === 'wand' ? 'Selecting lettering…' : 'Restoring the selected area…');
    try {
      const data = await pageForm(page, retouchScope === 'dialogue', signal);
      data.append('stroke', JSON.stringify({mode, scope: retouchScope, radius: brushSize, points}));
      const result = await enginePage('retouch', data, signal);
      signal.throwIfAborted();
      if (result.image) {
        updatePage({src: keepImage(result.image), original: page.original || page.src, preview: result.preview || page.preview});
        notify(retouchScope === 'artwork' ? 'Selected artwork retouched.' : 'Dialogue retouched.');
      } else if (result.state === 'protected') notify('SFX and art are protected in Dialogue mode. Choose Artwork for manual retouching.');
      else notify(retouchScope === 'artwork' ? 'No nearby lettering found. Paint over it with Heal.' : 'No dialogue ink found here. Try the lettering on the image layer.');
    } catch (error) {notify(signal.aborted ? 'Operation stopped.' : error.message);}
    finally {endOperation(); setStrokePreview([]);}
  }
  async function cleanSelectedBox(box) {
    const signal = beginOperation(areaKind === 'narration' ? 'Restoring narration background…' : 'Restoring logo background…', true);
    try {
      const data = await pageForm(page, false, signal);
      data.append('selection', JSON.stringify({
        start: {x: box.x, y: box.y}, end: {x: box.x + box.w, y: box.y + box.h},
        kind: areaKind, full_area: fillSelection
      }));
      const result = await enginePage('clean-area', data, signal, done => reportOperationProgress(signal, done));
      signal.throwIfAborted();
      if (!result.image) {
        notify('No lettering detected in the box. Draw closer to the text or enable Restore whole box.');
        return;
      }
      let regions = page.regions;
      if (result.region) {
        const r = result.region;
        const match = regions.find(existing => existing.kind === 'narration' &&
          r.x < existing.x + existing.w && r.x + r.w > existing.x &&
          r.y < existing.y + existing.h && r.y + r.h > existing.y);
        const next = match
          ? {...match, ...r, active: true}
          : {...makeRegion(r, {...style, ...useSourceTypography, font: style.narrationFont, color: '#ffffff'}), kind: 'narration'};
        regions = match ? regions.map(existing => existing.id === match.id ? next : existing) : insertReadingRegion(regions, next);
        setSelected(next.id);
        setSelectedSticker(null);
        setTab('typography');
        setTool('select');
        setShowRegions(true);
      }
      updatePage({src: keepImage(result.image), original: page.original || page.src,
        preview: result.preview || page.preview, regions});
      notify(result.region ? 'Narration cleaned and text region activated.' : 'Logo selection restored.');
    } catch (error) {notify(signal.aborted ? 'Operation stopped.' : error.message);}
    finally {endOperation();}
  }
  async function applyBrush(points) {
    setToast('');
    const signal = beginOperation('Applying brush…');
    try {
      const blob = await rasterize(loaded, page.width, page.height, ctx => {
        signal.throwIfAborted();
        brushStroke(ctx, points, brushSize, brushColor);
      });
      signal.throwIfAborted();
      const src = keepImage(blob);
      const preview = await loadImage(src).then(thumbnail).catch(() => page.preview);
      if (signal.aborted) {
        URL.revokeObjectURL(src);
        pageURLs.current.delete(src);
        signal.throwIfAborted();
      }
      updatePage({src, original: page.original || page.src, preview});
    } catch (error) {notify(signal.aborted ? 'Brush stroke stopped.' : 'Brush stroke could not be applied. ' + error.message);}
    finally {endOperation(); setStrokePreview([]);}
  }
  function move(event) {
    const data = gesture.current;
    if (!data) return;
    if (data.kind === 'pan') {
      setPan({x: (event.evt.touches?.[0] || event.evt).clientX - data.x, y: (event.evt.touches?.[0] || event.evt).clientY - data.y});
      return;
    }
    const p = point();
    if (!p) return;
    if (data.points) {
      const previous = data.points.at(-1);
      if (data.points.length < 5000 && Math.hypot(p.x - previous.x, p.y - previous.y) > 1) {
        data.points.push(p);
        setStrokePreview([...data.points]);
      }
      return;
    }
    const dx = p.x - data.start.x, dy = p.y - data.start.y;
    if (data.kind === 'region' || data.kind === 'cleanup-box') data.draft = {x: Math.min(p.x, data.start.x), y: Math.min(p.y, data.start.y), w: Math.abs(dx), h: Math.abs(dy)};
    if (data.kind === 'move' || data.kind === 'move-sticker') data.draft = {...data.box, x: Math.max(0, Math.min(page.width - data.box.w, data.box.x + dx)), y: Math.max(0, Math.min(page.height - data.box.h, data.box.y + dy))};
    if (data.kind === 'resize-sticker') {
      const slope = data.box.h / data.box.w;
      data.draft = resizeSticker(data.box, data.box.w + (dx + dy * slope) / (1 + slope * slope), page);
    }
    if (data.kind === 'resize') {
      const box = data.box;
      const [sideX, sideY] = data.corner;
      const {a, b, c, d} = regionMatrix(box);
      const localX = d * dx - c * dy;
      const localY = a * dy - b * dx;
      const w = Math.max(Math.min(12, box.w), Math.min(page.width, box.w + sideX * localX));
      const h = Math.max(Math.min(12, box.h), Math.min(page.height, box.h + sideY * localY));
      const shiftX = sideX * (w - box.w) / 2;
      const shiftY = sideY * (h - box.h) / 2;
      const x = Math.max(0, Math.min(page.width - w, box.x + (box.w - w) / 2 + a * shiftX + c * shiftY));
      const y = Math.max(0, Math.min(page.height - h, box.y + (box.h - h) / 2 + b * shiftX + d * shiftY));
      data.draft = {...box, x, y, w, h, autoFit: false};
    }
    setDraft(data.draft);
  }
  function end() {
    const data = gesture.current;
    if (!data) return;
    gesture.current = null;
    if (data.points) {
      if (data.kind === 'brush') applyBrush(data.points);
      else applyRetouch(data.kind, data.points);
    }
    else if (data.kind === 'cleanup-box' && data.draft?.w > 10 && data.draft?.h > 10) {
      cleanSelectedBox(data.draft);
    } else if (data.kind === 'region' && data.draft?.w > 10 && data.draft?.h > 10) {
      const sibling = page.regions.find(box => box.id === pairAfter);
      const box = sibling ? {...sibling, ...data.draft, id: uid(), text: '', translationIndex: null, reviewed: false, sourceBounds: null}
        : makeRegion({...data.draft, kind: newRegionKind}, {...style,
          ...(newRegionKind === 'other' ? manualTypography : useSourceTypography), font: style[fontKey({kind: newRegionKind})]});
      const regions = sibling ? page.regions.flatMap(region => region === sibling ? [sibling, box] : [region])
        : insertReadingRegion(page.regions, box);
      updatePage({regions});
      setPairAfter(null);
      setSelected(box.id);
      setSelectedSticker(null);
      setTab('typography');
      setTool('select');
      setShowRegions(true);
    } else if (data.box && data.draft) {
      if (data.draft.src) editSticker(data.draft);
      else editRegion(data.box.id, data.draft);
    }
    setDraft(null);
  }

  const input = (ref, accept, handler, multiple = false) => <input hidden type="file" ref={ref} accept={accept} multiple={multiple} onChange={event => {const files = Array.from(event.target.files); event.target.value = ''; handler(multiple ? files : files[0]);}}/>;
  const toggleMenu = name => setMenu(menu === name ? '' : name);
  const adjustZoom = change => setZoom(value => Math.max(30, Math.min(300, value + change)));
  const metric = {x: 1 / usableFactor, y: 1 / usableFactor};
  const stickerSelection = draft?.src && draft.id === sticker?.id ? draft : sticker;
  const drawable = draftLayout ? layouts.map(layout => draft.id === layout.box.id ? draftLayout : layout) : layouts;

  return (
    <div className="studio" onDragOver={event => event.preventDefault()} onDrop={dropPages}>
      {input(pageInput, 'image/*', addPages, true)}
      {input(stickerInput, stickerFormats, addStickers, true)}
      {input(fontInput, '.ttf,.otf,.woff,.woff2,.zip', reviewFonts, true)}
      {input(translationInput, '.txt,.csv,.json', importText, true)}
      {input(projectInput, '.json', openProject)}
      <header className={'topbar' + (projectId ? ' hosted-topbar' : '')}>
        <div className="brand"><div className="brand-mark"><MessageSquare size={20} strokeWidth={2.5}/><span/></div><div><strong>inkwell<span>.</span></strong><small>SCANLATION STUDIO</small></div></div>
        <div className="project-meta">
          <div className="project-icon"><FolderOpen size={16}/></div>
          <div><input aria-label="Project name" value={title} onChange={event => setTitle(event.target.value)} disabled={!!busy}/><small>{pages.length} pages <b>·</b> {chapters.length} chapters</small></div>
        </div>
        <div className="top-actions">
          <IconButton icon={CircleHelp} label="Help and shortcuts" onClick={() => setHelp(true)}/>
          <span className="divider"/>
          <div className="menu-anchor"><button aria-label="Project" className="button secondary" onClick={() => toggleMenu('project')} disabled={!!busy}><FolderOpen size={16}/> <span>Project</span><ChevronDown size={13}/></button>
            {menu === 'project' && <div className="menu"><button onClick={saveProject}><ArrowDownToLine size={15}/> Save project</button><button onClick={() => {setMenu(''); projectInput.current.click();}}><FolderOpen size={15}/> Open project</button>
              {projectId && <a href={'/projects?from=' + projectId}><Layers size={15}/> My projects</a>}
            </div>}
          </div>
          <div className="menu-anchor"><button aria-label="Export" className="button primary" onClick={() => toggleMenu('export')} disabled={!!busy || !hasPages}><ArrowDownToLine size={16}/> <span>Export</span><ChevronDown size={13}/></button>
            {menu === 'export' && <div className="menu">
              <button onClick={() => exportImages('page')}><ArrowDownToLine size={15}/> Current page · PNG</button>
              <button onClick={() => exportImages('chapter')}><Archive size={15}/> Current chapter · ZIP</button>
              <button onClick={() => exportImages('all')}><Archive size={15}/> All chapters · ZIP</button>
            </div>}
          </div>
          {canManageAccounts && <a className="button secondary account-button" href={'/admin/accounts?project=' + projectId}>
            <UserRound size={16} aria-hidden="true"/> Бүртгэл
          </a>}
          {projectId && <SignOutButton disabled={!!busy || saveStatus === 'Saving…'} onError={notify}/>}
        </div>
      </header>

      <main className="workbench" inert={!!busy}>
        <nav className="toolrail" aria-label="Canvas tools">
          <div className="rail-caption">TOOLS</div>
          {tools.map(([id, label, Icon, key], i) => <div key={id} className={i === 2 || i === 5 ? 'tool-section' : ''}><button className={'tool ' + (tool === id ? 'chosen' : '')} aria-pressed={tool === id} title={label + ' (' + key + ')'} onClick={() => setTool(id)}><Icon size={19} strokeWidth={1.8}/><span>{id === 'region' ? 'Region' : id === 'wand' ? 'Wand' : id === 'heal' ? 'Heal' : id === 'hand' ? 'Pan' : id === 'brush' ? 'Brush' : id === 'cleanup-box' ? 'Clean box' : 'Select'}</span></button></div>)}
          <button className="tool rail-bottom" title="Help and shortcuts" onClick={() => setHelp(true)}><CircleHelp size={18}/><span>Help</span></button>
        </nav>
        <section className="middle">
          <div className="workspace-bar">
            <div className="workspace-info"><span className="page-symbol"><Layers size={16}/></span><div><strong>{hasPages ? 'Page ' + digits(chapterIndex + 1) : 'No pages'}</strong><small>{page.name}</small></div></div>
            <div className="workspace-actions">
              <IconButton icon={Undo2} label="Undo (Ctrl+Z)" disabled={!past.length || !!busy} onClick={undo}/>
              <IconButton icon={Redo2} label="Redo (Ctrl+Shift+Z)" disabled={!future.length || !!busy} onClick={redo}/>
              <button type="button" className="button secondary compare-toggle" aria-label="Compare original"
                title="Compare original" aria-pressed={comparing} disabled={!hasPages || !!busy}
                onClick={() => setShowOriginal(value => !value)}><Columns2 size={16}/><span>Compare</span></button>
              <span className="divider"/>
              <div className="menu-anchor cleanup-group"><button className="button cleanup" onClick={() => autoClean(false)} disabled={!!busy || !hasPages}><Sparkles size={16}/> <span>AI Clean</span></button><button className="cleanup-arrow" aria-label="Cleanup options" disabled={!!busy} onClick={() => toggleMenu('cleanup')}><ChevronDown size={14}/></button>
                {menu === 'cleanup' && <div className="menu"><button onClick={() => autoClean(true)} disabled={!hasPages}><ScanLine size={15}/> AI clean unchecked pages</button><button onClick={() => autoClean(true, true)} disabled={!hasPages}><Redo2 size={15}/> AI recheck all pages</button><button onClick={mergeCutPages} disabled={pages.length < 2}><Layers size={15}/> Merge cut bubbles</button><label className="cleanup-setting"><input type="checkbox" checked={autoOnImport} onChange={event => setAutoOnImport(event.target.checked)}/> Auto clean on import</label></div>}
              </div>
            </div>
          </div>
          <div className={'canvas-workspace' + (comparing ? ' comparing' : '')} onWheel={event => {if (event.ctrlKey || event.metaKey) adjustZoom(event.deltaY > 0 ? -10 : 10);}}>
            {hasPages && ['wand', 'brush', 'heal'].includes(tool) && <div className="brush-controls"><label>Size <input type="range" min="3" max="100" value={brushSize} onChange={event => setBrushSize(Number(event.target.value))}/> {brushSize}px</label>{tool !== 'brush' && <select aria-label="Retouch target" value={retouchScope} onChange={event => setRetouchScope(event.target.value)}><option value="dialogue">Dialogue</option><option value="artwork">Artwork / SFX</option></select>}{tool === 'brush' && <input type="color" aria-label="Brush color" value={brushColor} onChange={event => setBrushColor(event.target.value)}/>}</div>}
            {hasPages && tool === 'cleanup-box' && <div className="brush-controls">
              <select aria-label="Artwork cleanup type" value={areaKind} onChange={event => {setAreaKind(event.target.value); setFillSelection(false);}}>
                <option value="narration">Narration</option><option value="logo">Logo</option>
              </select>
              <label><input type="checkbox" checked={fillSelection} onChange={event => setFillSelection(event.target.checked)}/> Restore whole box</label>
            </div>}
            {hasPages && tool === 'split-bubble' && <div className="brush-controls guided-split-controls">
              <span role="status">{busy ? 'Fitting regions…' : splitStart
                ? 'Choose the center of the second bubble' : 'Choose the center for the existing translation'}</span>
              <IconButton icon={X} label="Cancel bubble split" onClick={cancelGuidedSplit}/>
            </div>}
            {hasPages && tool === 'region' && !pairAfter && <div className="brush-controls">
              <label>New region type <select value={newRegionKind} onChange={event => setNewRegionKind(event.target.value)}>
                {regionOptions}
              </select></label>
            </div>}
            {comparing && <section className="viewport original-viewport" aria-label="Original page">
              <div className="canvas-tag"><span/> ORIGINAL</div>
              <img className="page-canvas original-canvas" style={canvasStyle} src={page.original || page.src}
                alt={'Original · ' + page.name} draggable={false} />
            </section>}
            <div className="viewport" ref={viewport}>
            <div className="canvas-tag"><span/> {comparing ? 'EDITED' : 'CANVAS'}</div>
            {!hasPages ? <button className="button secondary" onClick={() => pageInput.current.click()}><ImagePlus size={18}/> Add pages</button> :
            <div className={'page-canvas mode-' + tool} style={canvasStyle}>
              <Stage ref={stage} width={display.width} height={display.height} scaleX={usableFactor} scaleY={usableFactor} onMouseDown={start} onMouseMove={move} onMouseUp={end} onMouseLeave={end} onTouchStart={start} onTouchMove={move} onTouchEnd={end} onTouchCancel={() => {gesture.current = null; setStrokePreview([]); setDraft(null);}}>
                <Layer>
                  <KonvaImage image={loaded} width={page.width} height={page.height}/>
                  <Shape listening={false} sceneFunc={ctx => drawable.forEach(layout => paintText(ctx, layout))}/>
                  {strokePreview.length === 1 && <Circle x={strokePreview[0].x} y={strokePreview[0].y} radius={brushSize} fill={tool === 'brush' ? brushColor : '#a686ff'} opacity={tool === 'brush' ? .85 : .45} listening={false}/>}
                  {strokePreview.length > 1 && <Line points={strokePreview.flatMap(p => [p.x, p.y])} stroke={tool === 'brush' ? brushColor : '#a686ff'} opacity={tool === 'brush' ? .85 : .45} strokeWidth={brushSize * 2} lineCap="round" lineJoin="round" listening={false}/>}
                  {showRegions && drawable.map(({box}) => {
                    const picked = bulkSelecting ? regionSelection.ids.has(box.id) : box.id === selected;
                    return <Line key={box.id} closed points={regionCorners(box).flatMap(({x, y}) => [x, y])}
                      stroke={picked ? '#c2a8ff' : box.active ? '#8b5cf6' : '#a1a1aa'} strokeWidth={(picked ? 2 : 1) * metric.x}
                      dash={picked ? undefined : [4 * metric.x, 3 * metric.x]} fill={picked ? 'rgba(139,92,246,.20)' : 'rgba(0,0,0,0)'}
                      onMouseDown={event => regionGesture(event, box, false)} onTouchStart={event => regionGesture(event, box, false)}/>;
                  })}
                  {stickers.map(item => <StickerImage key={item.id} sticker={draft?.id === item.id ? draft : item}
                    listening={tool === 'select' && !bulkSelecting} onPick={event => stickerGesture(event, item)}/>)}
                  {tool === 'select' && !bulkSelecting && stickerSelection && <>
                    <Rect x={stickerSelection.x} y={stickerSelection.y} width={stickerSelection.w} height={stickerSelection.h}
                      stroke="#c2a8ff" strokeWidth={2 * metric.x} listening={false}/>
                    <Rect x={stickerSelection.x + stickerSelection.w - 5 * metric.x} y={stickerSelection.y + stickerSelection.h - 5 * metric.x}
                      width={10 * metric.x} height={10 * metric.x} fill="#f1eaff" stroke="#9565f5" strokeWidth={metric.x}
                      onMouseDown={event => stickerGesture(event, sticker, true)} onTouchStart={event => stickerGesture(event, sticker, true)}/>
                  </>}
                  {showRegions && !bulkSelecting && tool !== 'split-bubble' && selectedLayout && (() => {
                    const box = selectedLayout.box;
                    return regionCorners(box).map(({x, y, sx, sy}, i) => {
                      return <Rect key={i} x={x-5*metric.x} y={y-5*metric.x} width={10*metric.x} height={10*metric.x} fill="#f1eaff" stroke="#9565f5" strokeWidth={metric.x} onMouseDown={event => regionGesture(event, box, [sx,sy])} onTouchStart={event => regionGesture(event, box, [sx,sy])}/>;
                    });
                  })()}
                  {tool === 'split-bubble' && splitStart && <Circle x={splitStart.x} y={splitStart.y} radius={7 * metric.x}
                    stroke="#fff" strokeWidth={2 * metric.x} fill="#7c3aed" listening={false}/>}
                  {draft && !draft.id && <Rect x={draft.x} y={draft.y} width={draft.w} height={draft.h} stroke="#a78bfa" strokeWidth={2 * metric.x} fill="rgba(139,92,246,.15)" listening={false}/>}
                </Layer>
              </Stage>
            </div>}
            </div>
            {hasPages && <>
            <div className="canvas-dimensions">{page.width} × {page.height} px</div>
            <div className="zoom-controls"><IconButton icon={Minus} label="Zoom out" onClick={() => adjustZoom(-10)}/><button onClick={() => {setZoom(100); setPan({x: 0, y: 0});}} title="Reset zoom">{zoom}%</button><IconButton icon={Plus} label="Zoom in" onClick={() => adjustZoom(10)}/><span className="divider"/><IconButton icon={Maximize} label="Fit page" onClick={() => {setZoom(100); setPan({x: 0, y: 0});}}/></div>
            <div className="canvas-eye"><IconButton icon={showRegions ? Eye : EyeOff} label={showRegions ? 'Hide regions' : 'Show regions'} onClick={() => setShowRegions(!showRegions)}/></div>
            </>}
          </div>
          <section className="filmstrip">
            <div className="film-header">
              <div><Layers size={15}/>
                <select aria-label="Current chapter" value={chapter} disabled={!hasPages} onChange={event => {
                  setMergeSelection(null);
                  const name = event.target.value;
                  choosePage(pages.find(item => chapterOf(item) === name));
                }}>{hasPages ? chapters.map(name => <option key={name} value={name}>{chapterName(name)}</option>) : <option value="">Pages</option>}</select>
                <span>{mergeSelection ? mergeImages + ' / ' + maxMergeImages + ' images' : chapterPages.length}</span>
              </div>
              {mergeSelection ? <div>
                <button className="button secondary" onClick={() => setMergeSelection(null)}>Cancel</button>
                <button className="button primary" disabled={mergeCount < 2} onClick={mergePages}>Merge vertically</button>
              </div> : <div>
                <IconButton icon={ArrowLeftToLine} label="Move page earlier" disabled={!hasPages || chapterIndex === 0} onClick={() => movePage(page.id, pages.indexOf(chapterPages[chapterIndex - 1]))}/>
                <IconButton icon={ArrowRightToLine} label="Move page later" disabled={!hasPages || chapterIndex >= chapterPages.length - 1} onClick={() => movePage(page.id, pages.indexOf(chapterPages[chapterIndex + 1]))}/>
                <IconButton icon={Trash2} label="Delete current page" disabled={!hasPages} onClick={deletePage}/>
                <IconButton icon={ListX} label="Delete all pages" disabled={!hasPages} onClick={deleteAllPages}/>
                <span className="divider"/>
                <IconButton icon={ChevronLeft} label="Previous page" disabled={chapterIndex <= 0} onClick={() => step(-1)}/>
                <IconButton icon={ChevronRight} label="Next page" disabled={!hasPages || chapterIndex >= chapterPages.length - 1} onClick={() => step(1)}/>
                <IconButton icon={Layers} label="Merge pages" disabled={chapterPages.length < 2} onClick={() => setMergeSelection([])}/>
              </div>}
            </div>
            <div className="thumbnails">
              {chapterPages.map((item, i) => <button key={item.id} className={'thumbnail ' + (item.id === page.id ? 'current' : '') + (dropPage === item.id ? ' drop-target' : '') + (mergeSelection?.includes(item.id) ? ' merge-selected' : '')}
                title={item.name} draggable={!mergeSelection} aria-pressed={mergeSelection ? mergeSelection.includes(item.id) : undefined}
                aria-label={mergeSelection ? 'Select page ' + (i + 1) : undefined}
                onDragStart={event => {event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', item.id); setDragPage(item.id);}}
                onDragEnd={() => {setDragPage(null); setDropPage(null);}}
                onDragOver={event => {if (dragPage && dragPage !== item.id) {event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setDropPage(item.id);}}}
                onDragLeave={() => setDropPage(null)}
                onDrop={event => {if (dragPage) {event.preventDefault(); event.stopPropagation(); movePage(dragPage, pages.indexOf(item)); setDragPage(null); setDropPage(null);}}}
                onClick={() => mergeSelection ? selectMergePage(item.id) : choosePage(item)}><img draggable={false} src={item.preview || item.src} loading="lazy" decoding="async" alt={'Page ' + (i + 1)}/><span>{digits(i + 1)}</span>{mergeSelection?.includes(item.id) && <Check className="merge-check" size={14} aria-hidden="true"/>}</button>)}
              <button className="add-page" onClick={() => pageInput.current.click()} disabled={!!busy}><ImagePlus size={19}/><span>Add pages</span></button>
              <button className="add-page" onClick={() => setFolderDraft(emptyFolderDraft)} disabled={!!busy}><FolderOpen size={19}/><span>Add chapter folders</span></button>
            </div>
          </section>
        </section>

        <aside className="inspector">
          <div className="inspector-heading"><div className="inspector-icon"><Type size={19}/></div><div><strong>Typesetting</strong><small>Text & speech bubbles</small></div></div>
          <div className="tabs">
            <button className={tab === 'typography' ? 'active' : ''} onClick={() => setTab('typography')}><Type size={15}/> Typography</button>
            <button className={tab === 'regions' ? 'active' : ''} onClick={() => setTab('regions')}><Frame size={15}/> Regions <span>{total}</span></button>
            <button className={tab === 'stickers' ? 'active' : ''} onClick={() => {
              setTab('stickers'); setTool('select'); setRegionSelection(null);
            }}><Sticker size={15}/> Stickers</button>
            <button className={tab === 'review' ? 'active' : ''} onClick={() => setTab('review')}><Check size={15}/> Review</button>
            <button className={tab === 'qa' ? 'active' : ''} onClick={() => setTab('qa')}><ClipboardCheck size={15}/> QA</button>
          </div>
          <div className="inspector-scroll">
            {tab === 'typography' ? <>
              <section className="settings">
                <div className="section-heading">Font settings</div>
                {fontGroups.map(group => {
                  const selectedOther = group.fontKey === 'otherFont' && manualRegion;
                  const defaultSize = textSize(style[group.sizeKey]);
                  const currentSize = selectedOther ? regionTextSize(style, region) : defaultSize;
                  return <div className="font-choice" key={group.fontKey}>
                    <div>
                      <label className="field-label" htmlFor={group.fontId}>{selectedOther ? 'Selected Other' : group.label} font</label>
                      <div className="select-wrap"><Type size={16}/><select id={group.fontId}
                        value={selectedOther ? region.font ?? style.otherFont : style[group.fontKey]}
                        onChange={event => setGroupFont(group.fontKey, event.target.value)}>
                        <option value={COMIC_FONT}>{COMIC_FONT} · Mongolian Cyrillic</option>
                        {['Arial', 'Georgia', 'Verdana', 'Times New Roman'].map(name => <option key={name} value={name}>{name}</option>)}
                        {fonts.map(font => <option key={font.family} value={font.family}>{font.label}</option>)}
                      </select><ChevronDown size={14}/></div>
                    </div>
                    <label className="field-label">Text size<div className="number-field">
                      <input aria-label={(selectedOther ? 'Selected Other' : group.label) + ' text size'} type="number" min="1" max="600"
                        title={selectedOther ? 'Clear this field to use the default Other size' : undefined}
                        defaultValue={currentSize} key={selectedOther ? region.id + ':' + currentSize : currentSize}
                        onBlur={event => {
                          const field = event.currentTarget;
                          if (selectedOther && field.value === '' && !field.validity.badInput) {
                            field.value = defaultSize;
                            if (region.otherTextSizeOverride != null) editRegion(region.id, {otherTextSizeOverride: null});
                            return;
                          }
                          const entered = field.valueAsNumber;
                          const size = Number.isFinite(entered) ? textSize(entered) : currentSize;
                          field.value = size;
                          if (size === currentSize) return;
                          if (selectedOther) editRegion(region.id, {otherTextSizeOverride: size});
                          else setStyle(current => ({...current, [group.sizeKey]: size,
                            ...(group.sizeKey === 'textSize' && {textSizeSet: true})}));
                        }}
                        onKeyDown={event => {if (event.key === 'Enter') event.currentTarget.blur();}}/><span>px</span>
                    </div></label>
                  </div>;
                })}
                <button className="button import-font" disabled={!!busy} onClick={() => fontInput.current.click()}><ArrowUpFromLine size={15}/> Import fonts / ZIP</button>
                {fonts.length > 0 && <button className="button import-font" disabled={!!busy} onClick={() => setFontManager(true)}><Trash2 size={15}/> Manage fonts</button>}
                {(region?.font?.startsWith('Imported ') || fontGroups.some(group => style[group.fontKey]?.startsWith('Imported '))) &&
                  <small className="field-note">Missing letters use {COMIC_FONT} (Ө, Ү, Ё).</small>}
                {!manualRegion && <div className="settings-row">
                  <label className="auto-color"><input type="checkbox" checked={activeStyle.autoFit !== false}
                    onChange={event => {
                      const autoFit = event.target.checked;
                      if (region) editRegion(region.id, {autoFit});
                      else updateStyle({autoFit});
                    }}/> Auto-size region</label>
                </div>}
                <div className="text-colors" key={region?.id ?? 'default'}>
                  {!manualRegion && <>
                  <label className="field-label" htmlFor="color-mode">Text color mode</label>
                  <div className="select-wrap color-mode"><select id="color-mode" value={colorMode(activeStyle)}
                    onChange={event => updateStyle({colorMode: event.target.value})}>
                    <option value="source">Match original</option>
                    <option value="contrast">Auto contrast</option>
                    <option value="manual">Manual color</option>
                  </select><ChevronDown size={14}/></div>
                  <button type="button" className="button import-font match-all" disabled={!hasPages}
                    title="Match original text colors and strokes for Bubble and Narration" onClick={matchAllRegions}><Layers size={15}/> Match original on all pages</button>
                  </>}
                  <ColorField label="Text color" value={region ? palette(region).fill :
                    (colorMode(activeStyle) === 'source' && activeStyle.textColorOverride) || activeStyle.color} recent={recentColors}
                    onChange={color => {
                      rememberColor(color);
                      if (colorMode(activeStyle) === 'source') {
                        if (color !== activeStyle.textColorOverride) updateStyle({textColorOverride: color});
                      } else if (color !== activeStyle.color || colorMode(activeStyle) !== 'manual') {
                        updateStyle({color, colorMode: 'manual'});
                      }
                    }}/>
                  {colorMode(activeStyle) === 'source' && activeStyle.textColorOverride && <button type="button"
                    className="button secondary restore-text-color" onClick={() => updateStyle({textColorOverride: null})}>Use original text color</button>}
                  <div className="settings-row outline-row">
                    <ColorField label="Stroke color" value={activeStyle.strokeColor || selectedLayout?.outline} recent={recentColors}
                      onChange={strokeColor => {
                        rememberColor(strokeColor);
                        if (strokeColor !== activeStyle.strokeColor) updateStyle({strokeColor});
                      }}/>
                    <label className="field-label">Stroke width<div className="number-field">
                      <input aria-label="Stroke width" type="number" min="0" max="50"
                        key={activeStyle.strokeWidth ?? 'default'}
                        defaultValue={activeStyle.strokeWidth ?? DEFAULT_STROKE_WIDTH}
                        onBlur={event => {
                          const field = event.currentTarget;
                          const strokeWidth = outlineSize(field.valueAsNumber);
                          const nextWidth = strokeWidth ?? DEFAULT_STROKE_WIDTH;
                          field.value = nextWidth;

                          if (nextWidth !== (activeStyle.strokeWidth ?? DEFAULT_STROKE_WIDTH)) {
                            updateStyle({strokeWidth});
                          }
                        }}
                        onKeyDown={event => {if (event.key === 'Enter') event.currentTarget.blur();}}/><span>px</span>
                    </div><small className="field-note">0 turns stroke off</small></label>
                  </div>
                  {(activeStyle.strokeColor || activeStyle.strokeWidth != null) && <div className="reset-stroke">
                    {activeStyle.strokeColor && <button type="button" className="button secondary"
                      onClick={() => updateStyle({strokeColor: null})}>{manualRegion ? 'Reset stroke color' : 'Use original stroke color'}</button>}
                    {activeStyle.strokeWidth != null && <button type="button" className="button secondary"
                      onClick={() => updateStyle({strokeWidth: null})}>Reset to 8 px</button>}
                  </div>}
                </div>
                <div className="field-label align-label">Alignment</div>
                <div className="alignment">
                  {[['left', AlignLeft], ['center', AlignCenter], ['right', AlignRight]].map(([align, Icon]) => <button key={align} title={align + ' align'} aria-pressed={activeStyle.align === align} className={activeStyle.align === align ? 'active' : ''} onClick={() => updateStyle({align})}><Icon size={17}/></button>)}
                  <button className={'bold-button ' + (activeStyle.bold ? 'active' : '')} title="Bold" aria-pressed={activeStyle.bold} onClick={() => updateStyle({bold: !activeStyle.bold})}><Bold size={17}/></button>
                </div>
                {!manualRegion && <button className="button apply-all" onClick={applyStyle}><Layers size={15}/> {region?.kind === 'narration' ? 'Apply to all narration' : 'Apply to all bubbles'}</button>}
              </section>
              <section className="settings translation">
                <div className="section-heading">Translation</div>
                {region ? <><label className="field-label" htmlFor="region-text">{regionType(region).label} {digits(page.regions.indexOf(region) + 1)}</label><textarea id="region-text" value={region.text} placeholder={manualRegion ? 'Type text…' : 'Type a translation…'} onChange={event => editRegion(region.id, {text: event.target.value})}/></> : <p>Select a region to edit its text.</p>}
                {region?.text?.trim() && <label className="review-status">
                  <input type="checkbox" checked={region.reviewed === true} onChange={event => editRegion(region.id, {reviewed: event.target.checked})}/>
                  Reviewed
                </label>}
                {selectedLayout && <output className="field-note" aria-label="Region dimensions">{Math.round(selectedLayout.box.w)} × {Math.round(selectedLayout.box.h)} px</output>}
                {selectedLayout?.overflow && <small className="field-note" role="status">Text exceeds the available space. Widen the region or use a smaller text size.</small>}
                {region && <div className="region-actions">
                  <div className="select-wrap region-type"><select aria-label="Region type" value={regionKind(region)}
                    onChange={event => changeRegionType(event.target.value)}>{regionOptions}</select><ChevronDown size={14}/></div>
                  <div className="settings-row region-transform">
                    {[['rotation', 'Rotation', 180], ['skew', 'Tilt', 60]].map(([key, label, limit]) => (
                      <label className="field-label" key={key}>{label}<div className="number-field">
                        <input key={region.id + ':' + (region[key] || 0)} aria-label={label} type="number"
                          min={-limit} max={limit} step="1" defaultValue={region[key] || 0}
                          onBlur={event => {
                            const field = event.currentTarget;
                            const value = Math.max(-limit, Math.min(limit, field.valueAsNumber || 0));
                            field.value = value;
                            if (value !== (region[key] || 0)) editRegion(region.id, {[key]: value});
                          }}
                          onKeyDown={event => {if (event.key === 'Enter') event.currentTarget.blur();}}/><span>°</span>
                      </div></label>
                    ))}
                  </div>
                  {!!(region.rotation || region.skew) && <button className="button secondary"
                    onClick={() => editRegion(region.id, {rotation: 0, skew: 0})}>Reset angle</button>}
                  {regionKind(region) === 'bubble' && <>
                    <button className="button secondary" onClick={() => detectBubblePlacement()}><AlignCenter size={14}/> Center in bubble</button>
                    <button className="button secondary" onClick={() => detectBubblePlacement({splitLinked: true})}><Columns2 size={14}/> Split linked bubbles</button>
                    <button className="button secondary" aria-pressed={tool === 'split-bubble'}
                      onClick={tool === 'split-bubble' ? cancelGuidedSplit : beginGuidedSplit}><Crosshair size={14}/> Split with two clicks</button>
                  </>}
                  {!manualRegion && <button className="button secondary" onClick={addSecondRegion}><Plus size={14}/> Add second region</button>}
                  <button className="button secondary" disabled={region.h < 24} onClick={() => splitRegion('rows')}>Split top / bottom</button>
                  <button className="button secondary" disabled={region.w < 24} onClick={() => splitRegion('columns')}>Split side by side</button>
                  <button className="button secondary" onClick={() => removeRegion(region.id)}><Trash2 size={14}/> Delete region</button>
                </div>}
                <button className="button import-translation" disabled={!!busy} onClick={() => translationInput.current.click()}><FileText size={16}/> Import translations <ArrowUpFromLine size={14}/></button>
                <small className="formats">TXT, CSV or JSON · Multiple files match chapter names</small>
                {waitingTranslations > 0 && <small className="formats" role="status">{waitingTranslations} {waitingTranslations === 1 ? 'translation waiting' : 'translations waiting'} for regions</small>}
              </section>
            </> : tab === 'qa' ? <QualityPanel pages={pages} style={style} chapters={chapters}
              chapter={chapters.includes(qaChapter) ? qaChapter : null} filter={qaFilter}
              onChapter={setQaChapter} onFilter={setQaFilter} onOpen={(target, box) => {
                choosePage(target);
                setSelected(box.id);
                setShowRegions(true);
                setTool('select');
                setTab('typography');
              }}/>
            : tab === 'review' ? <section className="settings chapter-review">
              <div className="settings-row">
                <label className="field-label">Chapter<select aria-label="Review chapter"
                  value={reviewChapter === null ? 'all' : 'chapter:' + reviewChapter} onChange={event =>
                    setReviewChapter(event.target.value === 'all' ? null : event.target.value.slice(8))}>
                  <option value="all">All chapters</option>
                  {chapters.map(name => <option key={name} value={'chapter:' + name}>{chapterName(name)}</option>)}
                </select></label>
                <label className="review-status"><input type="checkbox" checked={pendingReview}
                  onChange={event => setPendingReview(event.target.checked)}/> Pending only</label>
              </div>
              <button className="button import-translation" onClick={() => translationInput.current.click()}><FileText size={16}/> Import chapter translations</button>
              <label className="field-label">Target language
                <input className="translation-language" value={translationLanguage} maxLength={60}
                  onChange={event => setTranslationLanguage(event.target.value)}/>
              </label>
              <button className="button secondary" disabled={!translationReady || !translationLanguage.trim() ||
                !reviewPages.some(item => item.regions.some(box => box.active && !box.text?.trim()))}
                onClick={translateChapters}><Sparkles size={14}/> Translate empty regions</button>
              <small className="field-note">{translationReady
                ? 'Sends original region crops to the configured translation service.'
                : 'Configure a vision translation service to generate drafts here.'}</small>
              {reviewPages.map(item => {
                const boxes = item.regions.filter(box => box.active && (!pendingReview || !box.reviewed));
                if (!boxes.length) return null;
                return <div className="review-page" key={item.id}>
                  <h3>{chapterName(chapterOf(item))} · {item.name}</h3>
                  {boxes.map(box => <div className="review-entry" key={box.id}>
                    <button className="button secondary" onClick={() => {
                      choosePage(item);
                      setSelected(box.id);
                      setShowRegions(true);
                      setTool('select');
                    }}>{regionType(box).label} {digits(item.regions.indexOf(box) + 1)}</button>
                    <textarea aria-label={'Review ' + item.name + ' region ' + (item.regions.indexOf(box) + 1)}
                      value={box.text || ''} onChange={event => editRegion(box.id, {text: event.target.value}, item)}/>
                    <label className="review-status"><input type="checkbox" checked={box.reviewed === true} disabled={!box.text?.trim()}
                      onChange={event => editRegion(box.id, {reviewed: event.target.checked}, item)}/> Reviewed</label>
                  </div>)}
                </div>;
              })}
              {!reviewPages.some(item => item.regions.some(box => box.active && (!pendingReview || !box.reviewed))) &&
                <small className="field-note">No regions to review.</small>}
            </section> : tab === 'stickers' ? <section className="settings region-list">
              <button type="button" className="button import-font" disabled={!hasPages || !!busy}
                onClick={() => stickerInput.current.click()}><ImagePlus size={16}/> Add sticker</button>
              {!stickers.length && <small className="field-note">PNG, JPG or WebP</small>}
              {stickers.map(item => <div className={'region-item' + (item.id === selectedSticker ? ' active' : '')} key={item.id}>
                <img className="sticker-thumbnail" src={item.src} alt=""/>
                <button className="region-name" type="button" onClick={() => selectSticker(item.id)}>
                  <small>{item.name}</small>
                </button>
                <IconButton icon={Trash2} label={'Remove sticker ' + item.name} onClick={() => removeSticker(item.id)}/>
              </div>)}
              {sticker && <label className="field-label sticker-width">Sticker width<div className="number-field">
                <input type="number" aria-label="Sticker width" min="1" step="any" key={sticker.id + ':' + sticker.w}
                  defaultValue={Math.round(sticker.w)} onBlur={event => {
                    const width = event.currentTarget.valueAsNumber;
                    if (Number.isFinite(width) && width !== Math.round(sticker.w)) {
                      const resized = resizeSticker(sticker, width, page);
                      event.currentTarget.value = Math.round(resized.w);
                      if (resized.w !== sticker.w) editSticker(resized);
                    } else event.currentTarget.value = Math.round(sticker.w);
                  }} onKeyDown={event => {if (event.key === 'Enter') event.currentTarget.blur();}}/><span>px</span>
              </div></label>}
            </section> : <section className="settings region-list">
              <div className="section-heading">Text regions <span>{activeCount} active</span></div>
              <p>Choose a type, then draw a region on the canvas.</p>
              <button className="button import-font" onClick={() => {setTool('region'); setShowRegions(true);}}><Plus size={16}/> Add region</button>
              {total > 0 && <div className="region-bulk">
                {bulkSelecting ? <>
                  <button className="button secondary" onClick={() => setRegionSelection({page: page.id, ids: new Set(bulkCount === total ? [] : page.regions.map(box => box.id))})}>{bulkCount === total ? 'Clear selection' : 'Select all'}</button>
                  <button className="button secondary" onClick={() => setRegionSelection(null)}>Cancel</button>
                  <button className="button primary" disabled={!bulkCount} onClick={activateChosenRegions}>Activate selected ({bulkCount})</button>
                </> : <button className="button secondary" onClick={() => {
                  setRegionSelection({page: page.id, ids: new Set()});
                  setTool('select');
                  setShowRegions(true);
                }}>Select multiple</button>}
              </div>}
              {page.regions.map((box, i) => {
                const picked = bulkSelecting && regionSelection.ids.has(box.id);
                return <div className={'region-item ' + (picked || (!bulkSelecting && box.id === selected) ? 'active' : '')} key={box.id}>
                  <input aria-label={(bulkSelecting ? 'Select region ' : 'Activate bubble ') + (i + 1)} type="checkbox"
                    checked={bulkSelecting ? picked : box.active} onChange={event => bulkSelecting ? toggleRegionChoice(box.id) : editRegion(box.id, {active: event.target.checked})}/>
                  <button className="region-name" onClick={() => {
                    if (bulkSelecting) toggleRegionChoice(box.id);
                    else {setSelected(box.id); setSelectedSticker(null); setTool('select'); setShowRegions(true);}
                  }}><strong>{regionType(box).label} {digits(i + 1)}</strong><small>{box.text || 'Empty'}</small></button>
                  {!bulkSelecting && <IconButton icon={Trash2} label={'Delete bubble ' + (i + 1)} onClick={() => removeRegion(box.id)}/>}
                </div>;
              })}
              <button className="button import-translation" onClick={() => translationInput.current.click()}><FileText size={16}/> Import translations</button>
              {waitingTranslations > 0 && <small className="formats" role="status">{waitingTranslations} {waitingTranslations === 1 ? 'translation waiting' : 'translations waiting'} for regions</small>}
            </section>}
          </div>
          <div className="inspector-footer"><span/><div>{activeCount} active {activeCount === 1 ? 'region' : 'regions'} on this page</div></div>
        </aside>
      </main>
      <footer className="statusbar"><div className="status-work"><span className={busy ? 'status-dot working' : 'status-dot'}/><span className="status-operation" title={busy || undefined}>{busy || 'Ready'}</span>
        {operationProgress !== null && <span className="operation-progress">
          <progress aria-label="Operation progress" value={operationProgress} max={100}/>
          <span aria-hidden="true">{operationProgress}%</span>
        </span>}{saveStatus && <small role="status">{saveStatus}</small>}{canStop && <button type="button" className="stop-operation" onClick={stopOperation}>Stop</button>}</div><div><span>{hasPages ? `Page ${chapterIndex + 1} of ${chapterPages.length}` : 'No pages'}</span><span className="status-separator"/><span><Expand size={12}/> Original resolution</span></div></footer>
      {transfer && <div className="transfer" role="status">
        <div><strong>Ready to download</strong><small>{transfer.filename} · {(transfer.size / 1048576).toFixed(1)} MB</small></div>
        <a className="button primary" href={transfer.url} download={transfer.filename}><ArrowDownToLine size={16}/> Download file</a>
        <IconButton icon={X} label="Close download" onClick={() => setTransfer(null)}/>
      </div>}
      {folderDraft && <ChapterImport draft={folderDraft} reading={readingFolders} onPick={queueFolderPick}
        onSelect={(chapter, selected) => setFolderDraft(draft => ({...draft,
          groups: draft.groups.map(group => group.chapter === chapter ? {...group, selected} : group)}))}
        onAll={selected => setFolderDraft(draft => ({...draft, groups: draft.groups.map(group => ({...group, selected}))}))}
        onApply={importFolderSelection} onCancel={cancelFolderImport}/>}
      {translationPreview && <ImportPreview {...translationPreview} onCancel={() => setTranslationPreview(null)}
        onApply={applyTranslationImport}/>}
      {fontManager && <div className="modal-backdrop"><section className="modal font-review" role="dialog" aria-modal="true" aria-label="Manage fonts">
        <div className="modal-title"><h2>Manage fonts</h2><IconButton icon={X} label="Close font manager" disabled={!!busy} onClick={() => setFontManager(false)}/></div>
        <p>Text using a removed font switches to Arial.</p>
        {fonts.length ? <ul className="font-review-list managed-fonts">
          {fonts.map(font => <li key={font.family}><span>{font.label}</span><IconButton icon={Trash2} label={'Remove ' + font.label} disabled={!!busy} onClick={() => deleteImportedFont(font)}/></li>)}
        </ul> : <p>No imported fonts.</p>}
      </section></div>}
      {fontReview && <div className="modal-backdrop"><section className="modal font-review" role="dialog" aria-modal="true" aria-label="Choose fonts">
        <div className="modal-title"><h2>Choose fonts</h2><IconButton icon={X} label="Cancel font import" onClick={() => setFontReview(null)}/></div>
        <div className="font-review-actions">
          <button className="button secondary" onClick={() => setFontReview({...fontReview, selected: new Set(fontReview.entries.map((_, i) => i))})}>Select all</button>
          <button className="button secondary" onClick={() => setFontReview({...fontReview, selected: new Set()})}>Clear selection</button>
        </div>
        <div className="font-review-list">{fontReview.entries.map((entry, i) => <label key={i}>
          <input type="checkbox" checked={fontReview.selected.has(i)} onChange={event => {
            const selected = new Set(fontReview.selected);
            if (event.target.checked) selected.add(i); else selected.delete(i);
            setFontReview({...fontReview, selected});
          }}/>{entry.name}
        </label>)}</div>
        <button className="button primary" disabled={!fontReview.selected.size} onClick={() => importFonts(fontReview.entries.filter((_, i) => fontReview.selected.has(i)))}>
          <ArrowUpFromLine size={16}/> Import {fontReview.selected.size} selected
        </button>
      </section></div>}
      {toast && <div className="toast" role="status"><MessageSquare size={16}/>{toast}<IconButton icon={X} label="Dismiss" onClick={() => setToast('')}/></div>}
      {help && <div className="modal-backdrop" onClick={() => setHelp(false)}><section className="modal" role="dialog" aria-modal="true" aria-label="Workspace help" onClick={event => event.stopPropagation()}><div className="modal-title"><h2>Workspace shortcuts</h2><IconButton icon={X} label="Close" onClick={() => setHelp(false)}/></div>{tools.map(([id, label, Icon, key]) => <div className="shortcut" key={id}><Icon size={16}/>{label}<kbd>{key}</kbd></div>)}<p>Brush paints anywhere on the image. Draw a box with Clean box to remove narration or logos. Use Artwork / SFX with Heal or Wand for manual retouching. Drag page thumbnails to reorder them. Use Undo to restore a removed page.</p></section></div>}
    </div>
  );
}
