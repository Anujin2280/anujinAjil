'use client';

import {useState} from 'react';

export default function AccountsPanel({adminEmail, initialAccounts}) {
  const [accounts, setAccounts] = useState(initialAccounts);
  const [editing, setEditing] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');

  async function update(method, input, message, resetAdmin = false) {
    setBusy(true);
    setError('');
    setStatus('');
    try {
      const response = await fetch('/api/admin/accounts', {method,
        headers: {'Content-Type': 'application/json'}, body: JSON.stringify(input)});
      const data = await response.json();
      if (!response.ok) {
        setError(data.error);
        return false;
      }
      if (resetAdmin) {
        window.location.assign('/');
        return true;
      }
      setAccounts(data.accounts);
      setEditing('');
      setStatus(message);
      return true;
    } catch {
      setError('Бүртгэлийн өөрчлөлтийг хадгалж чадсангүй. Дахин оролдоно уу.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    if (await update('POST', {email: fields.get('email'), password: fields.get('password')}, 'Бүртгэл нэмэгдлээ.')) {
      form.reset();
    }
  }

  function reset(event, account) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    update('PATCH', {email: account.email, password: fields.get('password')}, 'Нууц үг шинэчлэгдлээ.');
  }

  async function changeOwnPassword(event) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const password = fields.get('password');
    setStatus('');
    if (password !== fields.get('confirmation')) {
      setError('Шинэ нууц үгүүд таарахгүй байна.');
      return;
    }
    await update('PATCH', {email: adminEmail, currentPassword: fields.get('currentPassword'), password}, '', true);
  }

  function revoke(email) {
    if (window.confirm(`${email} хаягийн нэвтрэх эрхийг цуцлах уу?`)) {
      update('DELETE', {email}, 'Нэвтрэх эрх цуцлагдлаа.');
    }
  }

  return <div className="admin-accounts">
    <form className="sign-in-form admin-password" onSubmit={changeOwnPassword}>
      <h2>Нууц үг солих</h2>
      <input type="hidden" name="username" autoComplete="username" value={adminEmail}/>
      <label htmlFor="account-current-password">Одоогийн нууц үг</label>
      <input id="account-current-password" name="currentPassword" type="password" autoComplete="current-password"
        maxLength={256} required/>
      <label htmlFor="account-new-password">Шинэ нууц үг</label>
      <input id="account-new-password" name="password" type="password" autoComplete="new-password"
        minLength={12} maxLength={256} required/>
      <label htmlFor="account-confirm-password">Шинэ нууц үгээ давтах</label>
      <input id="account-confirm-password" name="confirmation" type="password" autoComplete="new-password"
        minLength={12} maxLength={256} required/>
      <small>Шинэ нууц үг 12-оос доошгүй тэмдэгттэй байна. Хадгалсны дараа дахин нэвтэрнэ.</small>
      <button type="submit" className="button primary" disabled={busy}>Нууц үг солих</button>
    </form>
    <form className="sign-in-form admin-add" onSubmit={add}>
      <h2>Бүртгэл нэмэх</h2>
      <label htmlFor="new-account-email">Gmail хаяг</label>
      <input id="new-account-email" name="email" type="email" autoComplete="off" maxLength={254} required/>
      <label htmlFor="new-account-password">Inkwell-ийн нууц үг</label>
      <input id="new-account-password" name="password" type="password" autoComplete="new-password"
        minLength={12} maxLength={256} required/>
      <small>12-оос доошгүй тэмдэгт оруулна.</small>
      <button type="submit" className="button primary" disabled={busy}>Бүртгэл нэмэх</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {status && <p role="status">{status}</p>}
    <h2>Зөвшөөрсөн хаягууд</h2>
    <ul className="admin-accounts-list">
      {accounts.map(account => <li key={account.email}>
        <div className="admin-account-row">
          <div><strong>{account.email}</strong>{account.admin && <small>Админ</small>}</div>
          {!account.admin && <div className="account-controls">
            <button type="button" className="button secondary" disabled={busy}
              onClick={() => setEditing(account.email)}>Нууц үг шинэчлэх</button>
            <button type="button" className="button secondary" disabled={busy}
              onClick={() => revoke(account.email)}>Эрх цуцлах</button>
          </div>}
        </div>
        {editing === account.email && <form className="sign-in-form" onSubmit={event => reset(event, account)}>
          <label htmlFor="reset-account-password">Шинэ нууц үг</label>
          <input id="reset-account-password" name="password" type="password" autoComplete="new-password"
            minLength={12} maxLength={256} required autoFocus/>
          <div className="account-controls">
            <button type="submit" className="button primary" disabled={busy}>Хадгалах</button>
            <button type="button" className="button secondary" disabled={busy}
              onClick={() => setEditing('')}>Болих</button>
          </div>
        </form>}
      </li>)}
    </ul>
  </div>;
}
