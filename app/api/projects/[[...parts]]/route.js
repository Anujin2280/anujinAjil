import {currentAccount, hostedMode, sameSiteMutation} from '../../../server/account';
import {createProject, discardProjectImages, listProjects, loadProject, loadProjectImage, ProjectError,
  readProjectUpdate, saveProjectImage, saveProjectRecord} from '../../../server/projects';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = {'Cache-Control': 'private, no-store'};
const json = (body, status = 200) => Response.json(body, {status, headers});

async function projects(request, {params}) {
  if (!hostedMode()) return json({error: 'Projects are available in hosted mode.'}, 404);
  const account = await currentAccount();
  if (!account) return json({error: 'Sign in to open your projects.'}, 401);
  const {parts = []} = await params;
  const [id, resource, assetId] = parts;
  const asset = parts.length === 3 && resource === 'images';
  try {
    if (request.method === 'GET') {
      if (!parts.length) return json({projects: await listProjects(account.id)});
      if (parts.length === 1) return json({record: (await loadProject(account.id, id)).record});
      if (asset) {
        const image = await loadProjectImage(account.id, id, assetId);
        return new Response(image.stream, {headers: {...headers,
          'Content-Type': image.type,
          'Content-Length': String(image.size),
          'Content-Disposition': 'attachment',
          'Content-Security-Policy': "default-src 'none'; sandbox",
          'X-Content-Type-Options': 'nosniff',
        }});
      }
    } else {
      if (!sameSiteMutation(request)) return json({error: 'Open Inkwell to save your project.'}, 403);
      if (request.method === 'POST' && !parts.length) return json({id: await createProject(account.id)}, 201);
      if (request.method === 'PUT' && parts.length === 1) {
        return json({revision: await saveProjectRecord(account.id, id, await readProjectUpdate(request))});
      }
      if (request.method === 'PUT' && asset) {
        await saveProjectImage(account.id, id, assetId, request);
        return new Response(null, {status: 204, headers});
      }
      if (request.method === 'DELETE' && parts.length === 2 && resource === 'images') {
        await discardProjectImages(account.id, id, await readProjectUpdate(request));
        return new Response(null, {status: 204, headers});
      }
    }
    return json({error: 'Project not found.'}, 404);
  } catch (error) {
    if (error instanceof ProjectError) return json({error: error.message}, error.status);
    if (error.code === 'ENOSPC') return json({error: 'Project storage is full. The import needs more free server disk space.'}, 507);
    console.error('Inkwell project storage failed', error.code || error.name);
    return json({error: 'Project storage is temporarily unavailable.'}, 500);
  }
}

export {projects as DELETE, projects as GET, projects as POST, projects as PUT};
