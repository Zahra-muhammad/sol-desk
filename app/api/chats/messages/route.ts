import { handle, json, requireSession } from '@/lib/server/http';
import { getChatInfo, listChat } from '@/lib/server/repo';
import { ID_RE } from '@/lib/shared/ids';

export const dynamic = 'force-dynamic';

/** GET ?id= → the chat and its latest messages, oldest first. */
export const GET = handle(async (req: Request) => {
  const a = await requireSession(req);
  if (a instanceof Response) return a;
  const id = new URL(req.url).searchParams.get('id') ?? '';
  if (!ID_RE.test(id)) return json({ error: 'bad request' }, 400);
  const chat = await getChatInfo(a.db, id);
  if (!chat) return json({ error: 'No such chat.' }, 404);
  return json({ chat, messages: await listChat(a.db, id) });
});
