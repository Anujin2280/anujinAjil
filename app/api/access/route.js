import {canCheckAccount, hasAccount, hostedMode, hostedReady, sameSiteMutation} from '../../server/account';

export const runtime = 'nodejs';

function reply(body, status = 200) {
  return Response.json(body, {status, headers: {'Cache-Control': 'no-store'}});
}

export async function POST(request) {
  if (!hostedMode()) return reply({allowed: false}, 404);
  if (!await hostedReady()) return reply({allowed: false}, 503);
  if (!sameSiteMutation(request)) return reply({allowed: false}, 403);
  if (!canCheckAccount()) return reply({allowed: false}, 429);

  const decoder = new TextDecoder();
  let email = '';
  let bytes = 0;
  for await (const chunk of request.body || []) {
    bytes += chunk.byteLength;
    if (bytes > 512) return reply({allowed: false}, 413);
    email += decoder.decode(chunk, {stream: true});
  }
  return reply({allowed: await hasAccount(email + decoder.decode())});
}
