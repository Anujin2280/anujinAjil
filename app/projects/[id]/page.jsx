import {notFound, redirect} from 'next/navigation';
import {currentAccount, hostedMode} from '../../server/account';
import {loadProject, ProjectError} from '../../server/projects';
import EditorEntry from '../../editor-entry';

export const dynamic = 'force-dynamic';

export default async function Project({params}) {
  if (!hostedMode()) notFound();
  const account = await currentAccount();
  if (!account) redirect('/');
  const {id} = await params;
  try {
    await loadProject(account.id, id);
  } catch (error) {
    if (error instanceof ProjectError && error.status === 404) notFound();
    throw error;
  }
  return <EditorEntry key={id} projectId={id} accountId={account.id} canManageAccounts={account.admin}/>;
}
