import {redirect} from 'next/navigation';
import {currentAccount, hostedMode, hostedReady} from './server/account';
import {openWorkspace} from './server/projects';
import {PasswordSignIn} from './account-controls';
import EditorEntry from './editor-entry';

export const dynamic = 'force-dynamic';

export default async function Home() {
  if (!hostedMode()) return <EditorEntry/>;
  const ready = await hostedReady();
  const account = ready ? await currentAccount() : null;
  if (account) redirect('/projects/' + await openWorkspace(account.id));

  return <main className="account-shell">
    <section className="account-panel sign-in-panel">
      <h1>Inkwell</h1>
      {ready ? <PasswordSignIn/> : <p role="status">Нэвтрэх эрхийг админ тохируулсны дараа энэ хэсэг нээгдэнэ.</p>}
    </section>
  </main>;
}
