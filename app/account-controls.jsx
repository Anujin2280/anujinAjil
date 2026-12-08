'use client';

import {useState} from 'react';
import {signIn} from 'next-auth/react';
import {FolderPlus} from 'lucide-react';
import {SignOutButton} from './session-controls';

export function PasswordSignIn() {
  const [email, setEmail] = useState('');
  const [approved, setApproved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [openTab, setOpenTab] = useState(false);

  async function submit(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    setOpenTab(false);
    try {
      if (!approved) {
        const response = await fetch('/api/access', {method: 'POST', body: email});
        if (response.status === 429) {
          setError('Олон удаа шалгасан байна. Түр хүлээгээд дахин оролдоно уу.');
        } else if (!response.ok) {
          throw new Error('Email check failed');
        } else if (!(await response.json()).allowed) {
          setError('Энэ хаягт нэвтрэх эрх олгоогүй байна.');
        } else {
          setEmail(email.trim().toLowerCase());
          setApproved(true);
        }
        return;
      }

      const response = await signIn('credentials', {
        email, password: form.get('password'), redirect: false, callbackUrl: '/',
      });
      if (response?.ok && !response.error) {
        const session = await fetch('/api/auth/session', {cache: 'no-store'});
        if (session.ok && (await session.json())?.user?.email === email) {
          window.location.assign('/');
        } else {
          setError('Нэвтрэлтийг браузерт хадгалж чадсангүй. Холбоосыг тусдаа табад нээгээд дахин оролдоно уу.');
          setOpenTab(true);
        }
        return;
      }
      setError(response?.error === 'RetryLater'
        ? 'Олон удаа оролдсон байна. Түр хүлээгээд дахин оролдоно уу.'
        : 'Нэвтэрч чадсангүй. Inkwell-д тохируулсан нууц үгээ шалгана уу.');
    } catch {
      setError('Сервертэй холбогдож чадсангүй. Дахин оролдоно уу.');
    } finally {
      setBusy(false);
    }
  }

  return <form className="sign-in-form" onSubmit={submit}>
    <label htmlFor="sign-in-email">Gmail хаяг</label>
    <input id="sign-in-email" name="email" type="email" autoComplete="username"
      value={email} onChange={event => {setEmail(event.target.value); setError('');}}
      readOnly={approved || busy} maxLength={254} required/>
    {approved && <>
      <label htmlFor="sign-in-password">Inkwell-ийн нууц үг</label>
      <input id="sign-in-password" name="password" type="password" autoComplete="current-password"
        maxLength={256} required autoFocus/>
    </>}
    {error && <p role="alert">{error}</p>}
    {openTab && <a className="new-tab" href="/" target="_blank" rel="noopener noreferrer">Тусдаа табад нээх</a>}
    <div className="sign-in-actions">
      <button className="button primary" disabled={busy} type="submit">
        {busy ? 'Шалгаж байна…' : approved ? 'Нэвтрэх' : 'Үргэлжлүүлэх'}
      </button>
      {approved && <button className="button secondary" type="button" disabled={busy}
        onClick={() => {setApproved(false); setError('');}}>Хаяг солих</button>}
    </div>
  </form>;
}

export function AccountControls() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function create() {
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/projects', {method: 'POST'});
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      window.location.assign('/projects/' + result.id);
    } catch (error) {
      setError(error.message || 'Could not create a project.');
      setBusy(false);
    }
  }
  return <div className="account-controls">
    <button type="button" className="button primary" onClick={create} disabled={busy}>
      <FolderPlus size={16}/> {busy ? 'Creating…' : 'New project'}
    </button>
    <SignOutButton disabled={busy} onError={setError}/>
    {error && <p role="alert">{error}</p>}
  </div>;
}
