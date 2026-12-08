'use client';

import {useEffect, useState} from 'react';
import {signOut} from 'next-auth/react';
import {LogOut} from 'lucide-react';

const logoutKey = 'inkwell:logout';

export function SessionGuard({children}) {
  const [ended, setEnded] = useState(false);

  useEffect(() => {
    if (ended) {
      window.location.replace('/');
      return;
    }
    const controller = new AbortController();
    const stream = new EventSource('/api/session');
    let checking = false;
    function leave() {
      stream.close();
      controller.abort();
      setEnded(true);
    }
    async function check() {
      if (checking || controller.signal.aborted) return;
      checking = true;
      try {
        const response = await fetch('/api/session', {method: 'HEAD', cache: 'no-store', signal: controller.signal});
        if (response.status === 401) leave();
      } catch {
        // A temporary connection failure does not end a session.
      } finally {
        checking = false;
      }
    }
    function onStorage(event) {
      if (event.key === logoutKey) check();
    }
    function onVisibility() {
      if (document.visibilityState === 'visible') check();
    }
    stream.addEventListener('ended', leave);
    stream.addEventListener('error', check);
    window.addEventListener('storage', onStorage);
    window.addEventListener('pageshow', check);
    document.addEventListener('visibilitychange', onVisibility);
    const periodic = setInterval(check, 8_000);
    return () => {
      stream.close();
      controller.abort();
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('pageshow', check);
      document.removeEventListener('visibilitychange', onVisibility);
      clearInterval(periodic);
    };
  }, [ended]);

  return ended ? null : children;
}

export function SignOutButton({disabled, onError}) {
  const [pending, setPending] = useState(false);

  async function leave() {
    setPending(true);
    try {
      await signOut({callbackUrl: '/', redirect: false});
      const response = await fetch('/api/session', {method: 'HEAD', cache: 'no-store'});
      if (response.status !== 401) throw new Error('Sign out failed');
      try {window.localStorage.setItem(logoutKey, String(Date.now()));} catch {}
      window.location.replace('/');
    } catch {
      onError('Бүртгэлээс гарч чадсангүй. Дахин оролдоно уу.');
      setPending(false);
    }
  }

  return <button type="button" className="button secondary sign-out-button" disabled={disabled || pending} onClick={leave}>
    <LogOut size={16} aria-hidden="true"/> {pending ? 'Гарч байна…' : 'Гарах'}
  </button>;
}
