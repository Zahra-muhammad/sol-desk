import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openDb, type DB } from '@/lib/server/db/connect';
import { notInArray } from 'drizzle-orm';
import { chatMessages, chats, items, projects } from '@/lib/server/db/schema';
import {
  addChat,
  createChat,
  deleteChat,
  listChat,
  listChats,
  exportAll,
  getDelta,
  getItem,
  getSettings,
  getState,
  importBackup,
  liveItems,
  liveProjects,
  patchSettings,
  pushItems,
  pushProjects,
  putLayout,
} from '@/lib/server/repo';
import { later, makeItem } from '../helpers/fixtures';

let db: DB;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ db, close } = await openDb('pglite:memory', { migrate: true }));
});
afterAll(() => close());
beforeEach(async () => {
  await db.delete(items);
  await db.delete(chatMessages);
  await db.delete(chats);
  // Keep only the two folders every desk starts with.
  await db.delete(projects).where(notInArray(projects.id, ['p1', 'p2']));
});

describe('save', () => {
  it('creates and reads back an item with every field intact', async () => {
    const it0 = makeItem({ type: 'meeting', title: 'Design review', date: '2026-11-18', time: '11:00', dur: 45, project: 'p1', with: 'Ali', link: 'zoom.us/x', notes: 'bring mockups' });
    const [saved] = await pushItems(db, [it0]);
    expect(saved).toEqual(it0);
    expect(await getItem(db, it0.id)).toEqual(it0);
  });

  it('applies a newer edit', async () => {
    const a = makeItem({ title: 'v1' });
    await pushItems(db, [a]);
    const b = { ...a, title: 'v2', done: true, updatedAt: later(a.updatedAt) };
    const [saved] = await pushItems(db, [b]);
    expect(saved.title).toBe('v2');
    expect(saved.done).toBe(true);
  });

  it('ignores an older edit — the newest updated_at wins', async () => {
    const a = makeItem({ title: 'newest' });
    await pushItems(db, [a]);
    const stale = { ...a, title: 'stale', updatedAt: later(a.updatedAt, -60_000) };
    const [saved] = await pushItems(db, [stale]);
    expect(saved.title).toBe('newest');
  });

  it('does not let a client clock push an edit far into the future', async () => {
    const a = makeItem({ updatedAt: new Date(Date.now() + 365 * 864e5).toISOString() });
    const [saved] = await pushItems(db, [a]);
    expect(Date.parse(saved.updatedAt)).toBeLessThanOrEqual(Date.now() + 61_000);
  });
});

describe('delete and undo', () => {
  it('soft-deletes: gone from the desk, kept in the database', async () => {
    const a = makeItem({ title: 'to delete' });
    await pushItems(db, [a]);
    const t = later(a.updatedAt);
    await pushItems(db, [{ ...a, deletedAt: t, updatedAt: t }]);
    expect((await liveItems(db)).map((x) => x.id)).not.toContain(a.id);
    expect((await getItem(db, a.id))?.deletedAt).toBe(t);
  });

  it('undo brings the item back exactly as it was', async () => {
    const a = makeItem({ title: 'oops', notes: 'keep me' });
    await pushItems(db, [a]);
    const t1 = later(a.updatedAt);
    await pushItems(db, [{ ...a, deletedAt: t1, updatedAt: t1 }]);
    const t2 = later(t1);
    await pushItems(db, [{ ...a, deletedAt: null, updatedAt: t2 }]);
    const back = (await liveItems(db)).find((x) => x.id === a.id);
    expect(back).toMatchObject({ title: 'oops', notes: 'keep me', deletedAt: null });
  });

  it('"clear finished to-dos" can be undone', async () => {
    const done = [makeItem({ done: true, title: 'a' }), makeItem({ done: true, title: 'b' })];
    const open = makeItem({ title: 'still open' });
    await pushItems(db, [...done, open]);
    const t = later(done[0].updatedAt);
    await pushItems(db, done.map((x) => ({ ...x, deletedAt: t, updatedAt: t })));
    expect((await liveItems(db)).map((x) => x.title)).toEqual(['still open']);
    const t2 = later(t);
    await pushItems(db, done.map((x) => ({ ...x, deletedAt: null, updatedAt: t2 })));
    expect((await liveItems(db)).map((x) => x.title).sort()).toEqual(['a', 'b', 'still open']);
  });

  it('a delete reaches other devices through the delta', async () => {
    const a = makeItem();
    await pushItems(db, [a]);
    const { cursor } = await getState(db);
    const t = later(a.updatedAt);
    await pushItems(db, [{ ...a, deletedAt: t, updatedAt: t }]);
    const d = await getDelta(db, new Date(cursor));
    expect(d.items.find((x) => x.id === a.id)?.deletedAt).toBe(t);
  });
});

describe('settings, folders, chat, layout', () => {
  it('patches only the fields sent', async () => {
    await patchSettings(db, { sound: false });
    const s = await getSettings(db);
    expect(s.sound).toBe(false);
    expect(s.theme).toBe('dark');
    await patchSettings(db, { sound: true });
  });

  it('project folders sync like items: newest wins, soft deletes reach other devices', async () => {
    const t0 = new Date().toISOString();
    const made = { id: 'pnew1', name: 'Atlas', notes: '', color: '#4cc9f0', position: 2, createdAt: t0, updatedAt: t0, deletedAt: null };
    await pushProjects(db, [made]);
    expect((await liveProjects(db)).map((p) => p.id)).toEqual(['p1', 'p2', 'pnew1']);
    const { cursor } = await getState(db);
    // An older edit loses.
    await pushProjects(db, [{ ...made, name: 'Old', updatedAt: new Date(Date.parse(t0) - 5000).toISOString() }]);
    expect((await liveProjects(db)).find((p) => p.id === 'pnew1')?.name).toBe('Atlas');
    const t1 = later(t0);
    await pushProjects(db, [{ ...made, deletedAt: t1, updatedAt: t1 }]);
    const d = await getDelta(db, new Date(cursor));
    expect(d.projects.find((p) => p.id === 'pnew1')?.deletedAt).toBe(t1);
    expect((await getState(db)).projects.map((p) => p.id)).toEqual(['p1', 'p2']);
  });

  it('keeps separate chats, each with its own messages', async () => {
    const a = await createChat(db, 'Plan the launch');
    const b = await createChat(db, 'Gym routine');
    await addChat(db, a.id, 'user', 'launch?');
    await addChat(db, b.id, 'user', 'gym?');
    await addChat(db, b.id, 'assistant', 'Mon/Wed/Fri');
    expect((await listChat(db, a.id)).map((m) => m.content)).toEqual(['launch?']);
    expect((await listChat(db, b.id)).map((m) => m.content)).toEqual(['gym?', 'Mon/Wed/Fri']);
    // The chat written to last comes first.
    expect((await listChats(db)).map((c) => c.title)).toEqual(['Gym routine', 'Plan the launch']);
  });

  it('new messages and deleted chats show up in the delta', async () => {
    const a = await createChat(db, 'One');
    const b = await createChat(db, 'Two');
    const { cursor } = await getState(db);
    await new Promise((r) => setTimeout(r, 15));
    const quiet = await getDelta(db, new Date(Date.now() + 60_000));
    expect(quiet.chats).toBeNull();
    await addChat(db, a.id, 'user', 'hi');
    expect((await getDelta(db, new Date(cursor))).chats?.map((c) => c.title)).toEqual(['One', 'Two']);
    await deleteChat(db, b.id);
    const d = await getDelta(db, new Date(cursor));
    expect(d.chats?.map((c) => c.title)).toEqual(['One']);
    expect(await listChat(db, b.id)).toEqual([]);
  });
});

describe('export and import', () => {
  it('round-trips everything into an empty desk', async () => {
    const a = makeItem({ title: 'Plan launch', date: '2026-12-01', project: 'pthird', notes: 'n' });
    const b = makeItem({ type: 'event', title: 'Gym', date: '2026-11-20', time: '07:00', dur: 60 });
    await pushItems(db, [a, b]);
    await patchSettings(db, { theme: 'light' });
    const [p1, p2] = await liveProjects(db);
    const t = new Date().toISOString();
    await pushProjects(db, [
      { ...p1, name: 'Atlas', updatedAt: t },
      { ...p2, name: 'Bloom', updatedAt: t },
      { id: 'pthird', name: 'Third', notes: 'x', color: '#4cc9f0', position: 2, createdAt: t, updatedAt: t, deletedAt: null },
    ]);
    const c = await createChat(db, 'Morning');
    await addChat(db, c.id, 'user', 'Plan my day');
    await addChat(db, c.id, 'assistant', 'Here you go', 0, 'Added 1 item');
    await putLayout(db, [{ key: 'today', x: 10, y: 20, w: 350, h: 470, open: true, z: 0 }]);

    const backup = JSON.parse(JSON.stringify(await exportAll(db)));
    expect(backup.app).toBe('sol-desk');
    expect(backup.items).toHaveLength(2);

    const other = await openDb('pglite:memory', { migrate: true });
    try {
      const res = await importBackup(other.db, backup);
      expect(res).toEqual({ items: 2, entries: 0, notes: 0, alarms: 0, projects: 3, skipped: 0 });
      const st = await getState(other.db);
      expect(st.items.map((x) => x.title).sort()).toEqual(['Gym', 'Plan launch']);
      expect(st.items.find((x) => x.title === 'Plan launch')).toMatchObject({ date: '2026-12-01', project: 'pthird', notes: 'n' });
      expect(st.settings).toMatchObject({ theme: 'light' });
      expect(st.projects.map((p) => [p.id, p.name, p.color])).toEqual([
        ['p1', 'Atlas', '#ffc93c'],
        ['p2', 'Bloom', '#ff6fc1'],
        ['pthird', 'Third', '#4cc9f0'],
      ]);
      expect(st.chats.map((x) => x.title)).toEqual(['Morning']);
      expect((await listChat(other.db, c.id)).map((m) => [m.content, m.actions])).toEqual([
        ['Plan my day', ''],
        ['Here you go', 'Added 1 item'],
      ]);
      expect(st.layout).toEqual([{ key: 'today', x: 10, y: 20, w: 350, h: 470, open: true, z: 0 }]);

      // Importing the same file twice doesn't duplicate anything.
      await importBackup(other.db, backup);
      const again = await getState(other.db);
      expect(again.items).toHaveLength(2);
      expect(again.chats).toHaveLength(1);
      expect(await listChat(other.db, c.id)).toHaveLength(2);
    } finally {
      await other.close();
    }
  });

  it('restoring a backup brings back items deleted after it was taken', async () => {
    const a = makeItem({ title: 'precious' });
    await pushItems(db, [a]);
    const backup = JSON.parse(JSON.stringify(await exportAll(db)));
    const t = later(a.updatedAt);
    await pushItems(db, [{ ...a, deletedAt: t, updatedAt: t }]);
    await importBackup(db, backup);
    expect((await liveItems(db)).map((x) => x.title)).toContain('precious');
  });

  it("imports the prototype's “Copy all my data” JSON", async () => {
    const proto = {
      items: [
        { id: 'iabc123', type: 'task', title: 'send invoice', date: '', time: '', dur: 0, project: 'p2', done: false, notes: '', with: '', created: 1763300000000 },
        { id: 'iabc124', type: 'meeting', title: 'call Ali', date: '2026-11-18', time: '15:00', dur: 30, project: '', done: true, doneAt: 1763300000000, notes: 'x', with: '', created: 1763300000000 },
        { id: 'bad id with spaces', type: 'task', title: 'skipped' },
      ],
      settings: { p1: { name: 'Atlas', notes: '' }, p2: { name: 'Bloom', notes: 'hi' } },
    };
    const res = await importBackup(db, proto);
    expect(res).toEqual({ items: 2, entries: 0, notes: 0, alarms: 0, projects: 2, skipped: 1 });
    const live = await liveItems(db);
    expect(live.find((x) => x.id === 'iabc123')).toMatchObject({ date: null, time: null, project: 'p2' });
    expect(live.find((x) => x.id === 'iabc124')).toMatchObject({ project: null, done: true });
    // Older backups keep the first two folders in settings.p1 / p2.
    expect((await liveProjects(db)).find((p) => p.id === 'p2')).toMatchObject({ name: 'Bloom', notes: 'hi' });
  });

  it('rejects something that is not a backup', async () => {
    await expect(importBackup(db, { hello: 'world' })).rejects.toThrow(/items/);
  });
});
