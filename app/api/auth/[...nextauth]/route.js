import NextAuth from 'next-auth';
import {authOptions, hostedMode, hostedReady} from '../../../server/account';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function auth(request, context) {
  if (!hostedMode()) return new Response(null, {status: 404});
  if (!await hostedReady()) return new Response(null, {status: 503});
  return NextAuth(authOptions())(request, context);
}

export {auth as GET, auth as POST};
