import {currentAccount, hostedMode, sameSiteMutation} from '../../server/account';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const actions = new Set(['clean', 'clean-area', 'translate', 'check-seam', 'bubble-placement', 'retouch']);

async function engine(request, {params}) {
  const isHosted = hostedMode();
  if (isHosted && !await currentAccount()) return Response.json({detail: 'Sign in to use the cleanup engine.'}, {status: 401});
  const {path} = await params;
  const [action, operation] = path;
  const get = request.method === 'GET';
  const job = path.length === 2 && /^[0-9a-f-]{36}$/i.test(operation);
  if (!(get
    ? (path.length === 1 && action === 'health') || (job && action === 'progress')
    : (path.length === 1 && actions.has(action)) || (job && action === 'cancel'))) {
    return Response.json({detail: 'Engine action not found.'}, {status: 404});
  }
  if (!get && isHosted && !sameSiteMutation(request)) {
    return Response.json({detail: 'Open Inkwell to use the cleanup engine.'}, {status: 403});
  }
  const headers = new Headers();
  for (const key of ['accept', 'content-type', 'content-length', 'x-inkwell-operation']) {
    const value = request.headers.get(key);
    if (value) headers.set(key, value);
  }

  try {
    const endpoint = (process.env.SCAN_ENGINE_URL || 'http://127.0.0.1:8011').replace(/\/$/, '');
    const response = await fetch(endpoint + '/' + path.join('/'), {
      method: request.method, headers, cache: 'no-store', signal: AbortSignal.timeout(180000),
      ...(request.body ? {body: request.body, duplex: 'half'} : {}),
    });
    const resultHeaders = new Headers({'Cache-Control': 'private, no-store'});
    for (const key of ['content-type', 'content-length']) {
      const value = response.headers.get(key);
      if (value) resultHeaders.set(key, value);
    }
    return new Response(response.body, {status: response.status, headers: resultHeaders});
  } catch {
    return Response.json({detail: 'The cleanup engine is temporarily unavailable.'}, {status: 502});
  }
}

export {engine as GET, engine as POST};
