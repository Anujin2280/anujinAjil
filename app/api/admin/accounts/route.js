import {currentAccount, hostedMode, sameSiteMutation, sessionId} from '../../../server/account';
import {AccountError, changeAccounts} from '../../../server/accounts';

export const runtime = 'nodejs';

function reply(body, status = 200) {
  return Response.json(body, {status, headers: {'Cache-Control': 'no-store'}});
}

async function manageAccounts(request) {
  if (!hostedMode()) return reply({error: 'Хуудас олдсонгүй.'}, 404);
  const account = await currentAccount();
  if (!account) return reply({error: 'Нэвтэрнэ үү.'}, 401);
  if (!account.admin || !sameSiteMutation(request)) return reply({error: 'Үйлдэл хийх эрхгүй байна.'}, 403);

  const input = await request.json().catch(() => null);
  const action = {POST: 'add', PATCH: 'reset', DELETE: 'revoke'}[request.method];
  try {
    const accounts = await changeAccounts(action, input, hash => !!hash && sessionId(account.email, hash) === account.session);
    return reply({accounts});
  } catch (error) {
    if (error instanceof AccountError) return reply({error: error.message}, error.status);
    console.error('Inkwell account change failed', error.code || error.name);
    return reply({error: 'Бүртгэлийн өөрчлөлтийг хадгалж чадсангүй.'}, 500);
  }
}

export {manageAccounts as POST, manageAccounts as PATCH, manageAccounts as DELETE};
