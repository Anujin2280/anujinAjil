'use client';

import dynamic from 'next/dynamic';
import {SessionGuard} from './session-controls';

const Editor = dynamic(() => import('./editor'), {ssr: false});

export default function EditorEntry(props) {
  const editor = <Editor {...props}/>;
  return props.projectId ? <SessionGuard>{editor}</SessionGuard> : editor;
}
