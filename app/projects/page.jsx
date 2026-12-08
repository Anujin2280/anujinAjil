import {ArrowLeft, FolderOpen} from 'lucide-react';
import {notFound, redirect} from 'next/navigation';
import {AccountControls} from '../account-controls';
import {SessionGuard} from '../session-controls';
import {currentAccount, hostedMode} from '../server/account';
import {listProjects} from '../server/projects';

export const dynamic = 'force-dynamic';

export default async function Projects({searchParams}) {
  if (!hostedMode()) notFound();
  const account = await currentAccount();
  if (!account) redirect('/');
  const projects = await listProjects(account.id);
  const {from} = await searchParams;
  const previous = projects.find(project => project.id === from) || projects[0];
  return <SessionGuard><main className="account-shell">
    <section className="account-panel">
      <header className="account-header">
        <div><h1>My projects</h1><p>{account.email}</p></div>
        <div className="account-controls">
          <a className="button secondary" href={previous ? '/projects/' + previous.id : '/'}><ArrowLeft size={16}/> Буцах</a>
          <AccountControls/>
        </div>
      </header>
      {projects.length ? <ul className="account-projects">
        {projects.map(project => <li key={project.id}>
          <a href={'/projects/' + project.id}><FolderOpen size={18}/><strong>{project.title}</strong></a>
        </li>)}
      </ul> : <p>Create a project to add pages, or open a saved Inkwell file from a new project.</p>}
    </section>
  </main></SessionGuard>;
}
