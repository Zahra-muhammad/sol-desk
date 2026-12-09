import { z } from 'zod';
import { handle, json, requireSession } from '@/lib/server/http';
import { createChat, deleteChat, listChats, renameChat } from '@/lib/server/repo';
import { ID_RE } from '@/lib/shared/ids';

export const dynamic = 'force-dynamic';

const CreateIn = z.object({ title: z.string().max(200).optional() });
const RenameIn = z.object({ id: z.string().regex(ID_RE), title: z.string().max(200) });

/** GET → every planner chat, most recent first. */
export const GET = handle(async (req: Request) => {
  const a = await requireSession(req);
  if (a instanceof Response) return a;
  return json({ chats: await listChats(a.db) });
});

/** POST { title? } → a new, empty chat. */
export const POST = handle(async (req: Request) => {
  const a = await requireSession(req, { activity: true });
  if (a instanceof Response) return a;
  const body = CreateIn.safeParse((await req.json().catch(() => ({}))) ?? {});
  if (!body.success) return json({ error: 'bad request' }, 400);
  return json({ chat: await createChat(a.db, body.data.title) });
});

/** PATCH { id, title } → rename a chat. */
export const PATCH = handle(async (req: Request) => {
  const a = await requireSession(req, { activity: true });
  if (a instanceof Response) return a;
  const body = RenameIn.safeParse(await req.json().catch(() => null));
  if (!body.success) return json({ error: 'bad request' }, 400);
  const chat = await renameChat(a.db, body.data.id, body.data.title);
  return chat ? json({ chat }) : json({ error: 'No such chat.' }, 404);
});

/** DELETE ?id= → delete a chat and everything in it. */
export const DELETE = handle(async (req: Request) => {
  const a = await requireSession(req, { activity: true });
  if (a instanceof Response) return a;
  const id = new URL(req.url).searchParams.get('id') ?? '';
  if (!ID_RE.test(id)) return json({ error: 'bad request' }, 400);
  await deleteChat(a.db, id);
  return json({ ok: true });
});
