import {currentAccount, hostedMode, sessionId} from '../../server/account';
import {readAccounts, watchAccount} from '../../server/accounts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = {'Cache-Control': 'private, no-store'};

export async function HEAD() {
  if (!hostedMode()) return new Response(null, {status: 404, headers});
  return new Response(null, {status: await currentAccount() ? 204 : 401, headers});
}

export async function GET(request) {
  if (!hostedMode()) return new Response(null, {status: 404, headers});
  const account = await currentAccount();
  if (!account) return new Response(null, {status: 401, headers});

  const encoder = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream({
    start(controller) {
      let closed = false;
      function stop() {
        if (closed) return;
        cleanup();
        controller.close();
      }
      function check(hash) {
        if (closed || (hash && sessionId(account.email, hash) === account.session)) return;
        controller.enqueue(encoder.encode('event: ended\ndata: 1\n\n'));
        stop();
      }
      const unsubscribe = watchAccount(account.email, check);
      const heartbeat = setInterval(() => {
        if (controller.desiredSize > 0) controller.enqueue(encoder.encode(': ping\n\n'));
      }, 15_000);
      cleanup = () => {
        closed = true;
        unsubscribe();
        clearInterval(heartbeat);
        request.signal.removeEventListener('abort', stop);
      };
      if (request.signal.aborted) {
        stop();
        return;
      }
      request.signal.addEventListener('abort', stop, {once: true});
      controller.enqueue(encoder.encode(': connected\n\n'));
      // Catch an account change between authentication and subscription.
      readAccounts().then(accounts => check(accounts.get(account.email)), stop);
    },
    cancel() { cleanup(); },
  });

  return new Response(stream, {headers: {...headers,
    'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no',
  }});
}
