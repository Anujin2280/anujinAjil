import {notFound, redirect} from 'next/navigation';
import {currentAccount, hostedMode} from '../../server/account';
import {accountList, readAccounts} from '../../server/accounts';
import {isProjectId} from '../../server/projects';
import {SessionGuard} from '../../session-controls';
import AccountsPanel from './accounts-panel';

export const dynamic = 'force-dynamic';

export default async function AdminAccounts({searchParams}) {
  if (!hostedMode()) notFound();
  const account = await currentAccount();
  if (!account) redirect('/');
  if (!account.admin) notFound();
  const {project} = await searchParams;

  return <SessionGuard><main className="account-shell">
    <section className="account-panel">
      <header className="account-header">
        <div><h1>Бүртгэл удирдах</h1><p>{account.email}</p></div>
        <a className="button secondary" href={isProjectId(project) ? '/projects/' + project : '/'}>Засварлагч руу буцах</a>
      </header>
      <AccountsPanel adminEmail={account.email} initialAccounts={accountList(await readAccounts())}/>
    </section>
  </main></SessionGuard>;
}
