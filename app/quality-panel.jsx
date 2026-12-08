'use client';

import {useEffect, useMemo, useState} from 'react';
import {ChevronRight} from 'lucide-react';
import {pageLettering, regionCorners} from './editor-utils';
import {regionType} from './region-types';
import {chapterName, chapterOf} from './translation-flow';

const issueTypes = [
  ['missing', 'Missing translation'],
  ['overflow', 'Text overflow'],
  ['outside', 'Outside page'],
];
const emptyInk = () => ({});

function outsidePage(box, page) {
  // Ignore floating-point noise from rotating onto an exact edge.
  return regionCorners(box).some(({x, y}) => x < -.01 || y < -.01 || x > page.width + .01 || y > page.height + .01);
}

function findIssues(pages, style) {
  const context = document.createElement('canvas').getContext('2d');
  return pages.flatMap(page => {
    const layoutFor = pageLettering(page, style, emptyInk, context);
    return page.regions.flatMap((box, index) => {
      if (!box.active) return [];
      const hasText = !!box.text?.trim();
      const layout = hasText ? layoutFor(box) : null;
      const issues = [];
      if (!hasText) issues.push('missing');
      if (hasText && (box.w < 4 || box.h < 4 || layout.overflow)) issues.push('overflow');
      if (outsidePage(box, page) || (layout?.box && layout.box !== box && outsidePage(layout.box, page))) issues.push('outside');
      return issues.length ? [{page, box, number: index + 1, issues}] : [];
    });
  });
}

export default function QualityPanel({pages, style, chapters, chapter, filter, onChapter, onFilter, onOpen}) {
  const [fontRevision, setFontRevision] = useState(0);
  useEffect(() => {
    const refresh = () => setFontRevision(previous => previous + 1);
    document.fonts.addEventListener('loadingdone', refresh);
    return () => document.fonts.removeEventListener('loadingdone', refresh);
  }, []);
  const scopedPages = useMemo(() => pages.filter(page => chapter === null || chapterOf(page) === chapter), [pages, chapter]);
  const results = useMemo(() => findIssues(scopedPages, style), [scopedPages, style, fontRevision]);
  const counts = {missing: 0, overflow: 0, outside: 0};
  for (const entry of results) for (const issue of entry.issues) counts[issue]++;
  const visible = results.filter(({issues}) => filter === 'all' || issues.includes(filter));

  return <section className="settings quality-panel" aria-label="Quality checks">
    <div className="section-heading">Quality checks</div>
    <label className="field-label">Chapter
      <select aria-label="QA chapter" value={chapter === null ? 'all' : 'chapter:' + chapter}
        onChange={event => onChapter(event.target.value === 'all' ? null : event.target.value.slice(8))}>
        <option value="all">All chapters</option>
        {chapters.map(name => <option key={name} value={'chapter:' + name}>{chapterName(name)}</option>)}
      </select>
    </label>
    <div className="quality-filters" aria-label="Filter issues">
      {[['all', 'All issues', results.length], ...issueTypes.map(([key, label]) => [key, label, counts[key]])]
        .map(([key, label, count]) => <button key={key} className="button secondary" aria-pressed={filter === key}
          onClick={() => onFilter(key)}>{label}<strong>{count}</strong></button>)}
    </div>
    {visible.length > 0 ? <ul className="quality-list">
      {visible.map(({page, box, number, issues}) => <li key={page.id + ':' + box.id}>
        <button type="button" className="quality-result" onClick={() => onOpen(page, box)}>
          <span><strong>{regionType(box).label} {number}</strong>
            <small>{chapterName(chapterOf(page))} · {page.name}</small>
            <small>{issueTypes.filter(([key]) => issues.includes(key)).map(([, label]) => label).join(' · ')}</small>
          </span><ChevronRight size={15}/>
        </button>
      </li>)}
    </ul> : <p className="field-note" role="status">{scopedPages.some(page => page.regions.some(box => box.active))
      ? 'No matching issues.' : 'No active regions to check.'}</p>}
  </section>;
}
