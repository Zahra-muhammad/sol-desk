import 'server-only';
import { and, asc, desc, eq, getTableColumns, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import { ID_RE, uid } from '@/lib/shared/ids';
import { PALETTE } from '@/lib/shared/projects';
import type { Alarm, Backup, ChatInfo, ChatMessage, FeedItem, SavedArticle, DeskDelta, DeskState, Item, Note, Project, Settings, SettingsPatch, TimeEntry, WinLayout } from '@/lib/shared/types';
import type { DB } from './db/client';
import { alarms, chatMessages, chats, items, notes, projects, savedArticles, settings, timeEntries, windowLayout } from './db/schema';
import { feedUrl, sanitizeArticle } from './feeds';
import { AlarmIn, EntryIn, ItemIn, LayoutIn, NoteIn, ProjectIn, SettingsPatchIn, normalizeImportedEntry, normalizeImportedItem } from './validate';

type ItemRow = typeof items.$inferSelect;
type SettingsRow = typeof settings.$inferSelect;

const CHAT_LIMIT = 60;
/** Overlap on "since" queries so a slow concurrent write is never missed. Merging is idempotent. */
const OVERLAP_MS = 10_000;
/** A client clock can't push an edit further than this into the future. */
const MAX_FUTURE_MS = 60_000;

export function toItem(r: ItemRow): Item {
  return {
    id: r.id,
    type: r.type,
    title: r.title,
    date: r.date,
    time: r.time,
    dur: r.dur,
    project: r.project,
    done: r.done,
    doneAt: r.doneAt ? r.doneAt.toISOString() : null,
    month: r.month,
    with: r.with,
    link: r.link,
    notes: r.notes,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    deletedAt: r.deletedAt ? r.deletedAt.toISOString() : null,
  };
}

export function toEntry(r: typeof timeEntries.$inferSelect): TimeEntry {
  return {
    id: r.id,
    label: r.label,
    project: r.project,
    startedAt: r.startedAt.toISOString(),
    endedAt: r.endedAt ? r.endedAt.toISOString() : null,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    deletedAt: r.deletedAt ? r.deletedAt.toISOString() : null,
  };
}

export function toNote(r: typeof notes.$inferSelect): Note {
  return {
    id: r.id,
    title: r.title,
    body: r.body,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    deletedAt: r.deletedAt ? r.deletedAt.toISOString() : null,
  };
}

export function toProject(r: typeof projects.$inferSelect): Project {
  return {
    id: r.id,
    name: r.name,
    notes: r.notes,
    color: r.color,
    position: r.position,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    deletedAt: r.deletedAt ? r.deletedAt.toISOString() : null,
  };
}

function toSettings(r: SettingsRow): Settings {
  return {
    theme: r.theme,
    sound: r.sound,
    css: r.css,
    deskWord: r.deskWord,
    updatedAt: r.updatedAt.toISOString(),
  };
}

function toChat(r: typeof chatMessages.$inferSelect): ChatMessage {
  return { id: r.id, chatId: r.chatId, role: r.role, content: r.content, addedCount: r.addedCount, actions: r.actions, createdAt: r.createdAt.toISOString() };
}

export function toAlarm(r: typeof alarms.$inferSelect): Alarm {
  return {
    id: r.id,
    label: r.label,
    at: r.at.toISOString(),
    dismissedAt: r.dismissedAt ? r.dismissedAt.toISOString() : null,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    deletedAt: r.deletedAt ? r.deletedAt.toISOString() : null,
  };
}

function toLayout(r: typeof windowLayout.$inferSelect): WinLayout {
  return { key: r.key as WinLayout['key'], x: r.x, y: r.y, w: r.w, h: r.h, open: r.open, z: r.z };
}

const ex = (col: string) => sql.raw(`excluded."${col}"`);

/** The database clock — used for sync cursors so every device agrees on "since". */
async function dbNow(db: DB): Promise<Date> {
  await ensureSettings(db);
  const [r] = await db
    .select({ now: sql<Date>`now()`.mapWith(settings.updatedAt) })
    .from(settings)
    .limit(1);
  return r.now;
}

// ---------------------------------------------------------------- items

/**
 * Upsert items. Newest `updatedAt` wins: an incoming edit older than what's stored is ignored.
 * Deletes are the same write with `deletedAt` set (soft delete). Returns the server's copy of each.
 */
export async function pushItems(db: DB, list: Item[], opts: { force?: boolean; now?: Date } = {}): Promise<Item[]> {
  if (!list.length) return [];
  const now = opts.now ?? new Date();
  const latest = new Map<string, Item>();
  for (const it of list) {
    const cur = latest.get(it.id);
    if (!cur || cur.updatedAt <= it.updatedAt) latest.set(it.id, it);
  }
  const rows = [...latest.values()].map((it) => ({
    id: it.id,
    type: it.type,
    title: it.title,
    date: it.date,
    time: it.time,
    dur: it.dur,
    project: it.project,
    done: it.done,
    doneAt: it.doneAt ? new Date(it.doneAt) : null,
    month: it.month,
    with: it.with,
    link: it.link,
    notes: it.notes,
    createdAt: new Date(it.createdAt),
    updatedAt: new Date(Math.min(Date.parse(it.updatedAt), now.getTime() + MAX_FUTURE_MS)),
    deletedAt: it.deletedAt ? new Date(it.deletedAt) : null,
    syncedAt: sql`now()`,
  }));

  for (let i = 0; i < rows.length; i += 500) {
    await db
      .insert(items)
      .values(rows.slice(i, i + 500))
      .onConflictDoUpdate({
        target: items.id,
        set: {
          type: ex('type'),
          title: ex('title'),
          date: ex('date'),
          time: ex('time'),
          dur: ex('dur'),
          project: ex('project'),
          done: ex('done'),
          doneAt: ex('done_at'),
          month: ex('month'),
          with: ex('with'),
          link: ex('link'),
          notes: ex('notes'),
          updatedAt: ex('updated_at'),
          deletedAt: ex('deleted_at'),
          syncedAt: sql`now()`,
        },
        ...(opts.force ? {} : { setWhere: sql`${items.updatedAt} <= excluded.updated_at` }),
      });
  }
  const ids = [...latest.keys()];
  const out: Item[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    const got = await db.select().from(items).where(inArray(items.id, ids.slice(i, i + 500)));
    out.push(...got.map(toItem));
  }
  return out;
}

export async function getItem(db: DB, id: string): Promise<Item | null> {
  const [r] = await db.select().from(items).where(eq(items.id, id));
  return r ? toItem(r) : null;
}

export async function liveItems(db: DB): Promise<Item[]> {
  const rows = await db.select().from(items).where(isNull(items.deletedAt)).orderBy(asc(items.date), asc(items.time));
  return rows.map(toItem);
}

// ---------------------------------------------------------------- time entries

/** Upsert tracked time. Same rules as items: newest updatedAt wins, deletes are soft. */
export async function pushEntries(db: DB, list: TimeEntry[], opts: { force?: boolean; now?: Date } = {}): Promise<TimeEntry[]> {
  if (!list.length) return [];
  const now = opts.now ?? new Date();
  const latest = new Map<string, TimeEntry>();
  for (const e of list) {
    const cur = latest.get(e.id);
    if (!cur || cur.updatedAt <= e.updatedAt) latest.set(e.id, e);
  }
  const rows = [...latest.values()].map((e) => ({
    id: e.id,
    label: e.label,
    project: e.project,
    startedAt: new Date(e.startedAt),
    endedAt: e.endedAt ? new Date(e.endedAt) : null,
    createdAt: new Date(e.createdAt),
    updatedAt: new Date(Math.min(Date.parse(e.updatedAt), now.getTime() + MAX_FUTURE_MS)),
    deletedAt: e.deletedAt ? new Date(e.deletedAt) : null,
    syncedAt: sql`now()`,
  }));
  for (let i = 0; i < rows.length; i += 500) {
    await db
      .insert(timeEntries)
      .values(rows.slice(i, i + 500))
      .onConflictDoUpdate({
        target: timeEntries.id,
        set: {
          label: ex('label'),
          project: ex('project'),
          startedAt: ex('started_at'),
          endedAt: ex('ended_at'),
          updatedAt: ex('updated_at'),
          deletedAt: ex('deleted_at'),
          syncedAt: sql`now()`,
        },
        ...(opts.force ? {} : { setWhere: sql`${timeEntries.updatedAt} <= excluded.updated_at` }),
      });
  }
  const ids = [...latest.keys()];
  const out: TimeEntry[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    out.push(...(await db.select().from(timeEntries).where(inArray(timeEntries.id, ids.slice(i, i + 500)))).map(toEntry));
  }
  return out;
}

// ---------------------------------------------------------------- notebook

/** Upsert notebook pages. Newest updatedAt wins; deletes are soft. */
export async function pushNotes(db: DB, list: Note[], opts: { force?: boolean; now?: Date } = {}): Promise<Note[]> {
  if (!list.length) return [];
  const now = opts.now ?? new Date();
  const latest = new Map<string, Note>();
  for (const n of list) {
    const cur = latest.get(n.id);
    if (!cur || cur.updatedAt <= n.updatedAt) latest.set(n.id, n);
  }
  const rows = [...latest.values()].map((n) => ({
    id: n.id,
    title: n.title,
    body: n.body,
    createdAt: new Date(n.createdAt),
    updatedAt: new Date(Math.min(Date.parse(n.updatedAt), now.getTime() + MAX_FUTURE_MS)),
    deletedAt: n.deletedAt ? new Date(n.deletedAt) : null,
    syncedAt: sql`now()`,
  }));
  for (let i = 0; i < rows.length; i += 500) {
    await db
      .insert(notes)
      .values(rows.slice(i, i + 500))
      .onConflictDoUpdate({
        target: notes.id,
        set: { title: ex('title'), body: ex('body'), updatedAt: ex('updated_at'), deletedAt: ex('deleted_at'), syncedAt: sql`now()` },
        ...(opts.force ? {} : { setWhere: sql`${notes.updatedAt} <= excluded.updated_at` }),
      });
  }
  const ids = [...latest.keys()];
  const out: Note[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    out.push(...(await db.select().from(notes).where(inArray(notes.id, ids.slice(i, i + 500)))).map(toNote));
  }
  return out;
}

export async function liveNotes(db: DB): Promise<Note[]> {
  const rows = await db.select().from(notes).where(isNull(notes.deletedAt)).orderBy(desc(notes.updatedAt));
  return rows.map(toNote);
}

// ---------------------------------------------------------------- alarms

/** Upsert alarms. Newest updatedAt wins; deletes are soft. */
export async function pushAlarms(db: DB, list: Alarm[], opts: { force?: boolean; now?: Date } = {}): Promise<Alarm[]> {
  if (!list.length) return [];
  const now = opts.now ?? new Date();
  const latest = new Map<string, Alarm>();
  for (const a of list) {
    const cur = latest.get(a.id);
    if (!cur || cur.updatedAt <= a.updatedAt) latest.set(a.id, a);
  }
  const rows = [...latest.values()].map((a) => ({
    id: a.id,
    label: a.label,
    at: new Date(a.at),
    dismissedAt: a.dismissedAt ? new Date(a.dismissedAt) : null,
    createdAt: new Date(a.createdAt),
    updatedAt: new Date(Math.min(Date.parse(a.updatedAt), now.getTime() + MAX_FUTURE_MS)),
    deletedAt: a.deletedAt ? new Date(a.deletedAt) : null,
    syncedAt: sql`now()`,
  }));
  for (let i = 0; i < rows.length; i += 500) {
    await db
      .insert(alarms)
      .values(rows.slice(i, i + 500))
      .onConflictDoUpdate({
        target: alarms.id,
        set: { label: ex('label'), at: ex('at'), dismissedAt: ex('dismissed_at'), updatedAt: ex('updated_at'), deletedAt: ex('deleted_at'), syncedAt: sql`now()` },
        ...(opts.force ? {} : { setWhere: sql`${alarms.updatedAt} <= excluded.updated_at` }),
      });
  }
  const ids = [...latest.keys()];
  const out: Alarm[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    out.push(...(await db.select().from(alarms).where(inArray(alarms.id, ids.slice(i, i + 500)))).map(toAlarm));
  }
  return out;
}

/** Alarms still to come or still ringing, plus the last 2 days of finished ones (for "Earlier"). */
export async function liveAlarms(db: DB): Promise<Alarm[]> {
  const from = new Date(Date.now() - 2 * 864e5);
  const rows = await db
    .select()
    .from(alarms)
    .where(and(isNull(alarms.deletedAt), or(gt(alarms.at, from), isNull(alarms.dismissedAt))))
    .orderBy(asc(alarms.at));
  return rows.map(toAlarm);
}

/** Entries from the last 60 days, plus a timer that is still running however old. */
export async function liveEntries(db: DB, days = 60): Promise<TimeEntry[]> {
  const from = new Date(Date.now() - days * 864e5);
  const rows = await db
    .select()
    .from(timeEntries)
    .where(and(isNull(timeEntries.deletedAt), or(gt(timeEntries.startedAt, from), isNull(timeEntries.endedAt))))
    .orderBy(asc(timeEntries.startedAt));
  return rows.map(toEntry);
}

// ---------------------------------------------------------------- project folders

/** Upsert project folders. Newest updatedAt wins; deletes are soft. */
export async function pushProjects(db: DB, list: Project[], opts: { force?: boolean; now?: Date } = {}): Promise<Project[]> {
  if (!list.length) return [];
  const now = opts.now ?? new Date();
  const latest = new Map<string, Project>();
  for (const p of list) {
    const cur = latest.get(p.id);
    if (!cur || cur.updatedAt <= p.updatedAt) latest.set(p.id, p);
  }
  const rows = [...latest.values()].map((p) => ({
    id: p.id,
    name: p.name,
    notes: p.notes,
    color: p.color,
    position: p.position,
    createdAt: new Date(p.createdAt),
    updatedAt: new Date(Math.min(Date.parse(p.updatedAt), now.getTime() + MAX_FUTURE_MS)),
    deletedAt: p.deletedAt ? new Date(p.deletedAt) : null,
    syncedAt: sql`now()`,
  }));
  await db
    .insert(projects)
    .values(rows)
    .onConflictDoUpdate({
      target: projects.id,
      set: {
        name: ex('name'),
        notes: ex('notes'),
        color: ex('color'),
        position: ex('position'),
        updatedAt: ex('updated_at'),
        deletedAt: ex('deleted_at'),
        syncedAt: sql`now()`,
      },
      ...(opts.force ? {} : { setWhere: sql`${projects.updatedAt} <= excluded.updated_at` }),
    });
  return (await db.select().from(projects).where(inArray(projects.id, [...latest.keys()]))).map(toProject);
}

/** Live project folders in desk order. */
export async function liveProjects(db: DB): Promise<Project[]> {
  const rows = await db.select().from(projects).where(isNull(projects.deletedAt)).orderBy(asc(projects.position), asc(projects.createdAt));
  return rows.map(toProject);
}

// ---------------------------------------------------------------- settings

export async function ensureSettings(db: DB) {
  await db.insert(settings).values({ id: 1 }).onConflictDoNothing();
}

export async function getSettings(db: DB): Promise<Settings> {
  await ensureSettings(db);
  const [r] = await db.select().from(settings).where(eq(settings.id, 1));
  return toSettings(r);
}

export async function patchSettings(db: DB, p: SettingsPatch): Promise<Settings> {
  await ensureSettings(db);
  const clean = Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined));
  if (Object.keys(clean).length) {
    await db
      .update(settings)
      .set({ ...clean, updatedAt: sql`now()`, syncedAt: sql`now()` })
      .where(eq(settings.id, 1));
  }
  return getSettings(db);
}

// ---------------------------------------------------------------- chats

function toChatInfo(r: typeof chats.$inferSelect): ChatInfo {
  return { id: r.id, title: r.title, createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString() };
}

/** Every chat, most recently used first. */
export async function listChats(db: DB): Promise<ChatInfo[]> {
  return (await db.select().from(chats).orderBy(desc(chats.updatedAt)).limit(200)).map(toChatInfo);
}

export async function getChatInfo(db: DB, id: string): Promise<ChatInfo | null> {
  const [r] = await db.select().from(chats).where(eq(chats.id, id));
  return r ? toChatInfo(r) : null;
}

export const chatTitle = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 60) || 'New chat';

export async function createChat(db: DB, title = 'New chat'): Promise<ChatInfo> {
  const [r] = await db.insert(chats).values({ id: uid(), title: chatTitle(title) }).returning();
  return toChatInfo(r);
}

export async function renameChat(db: DB, id: string, title: string): Promise<ChatInfo | null> {
  const [r] = await db.update(chats).set({ title: chatTitle(title), updatedAt: sql`now()` }).where(eq(chats.id, id)).returning();
  return r ? toChatInfo(r) : null;
}

/** Deletes a chat and its messages; other devices notice through settings.chat_cleared_at. */
export async function deleteChat(db: DB, id: string) {
  await ensureSettings(db);
  await db.delete(chatMessages).where(eq(chatMessages.chatId, id));
  await db.delete(chats).where(eq(chats.id, id));
  await db.update(settings).set({ chatClearedAt: sql`now()` }).where(eq(settings.id, 1));
}

/** The latest messages of one chat, oldest first. */
export async function listChat(db: DB, chatId: string, limit = CHAT_LIMIT): Promise<ChatMessage[]> {
  const rows = await db.select().from(chatMessages).where(eq(chatMessages.chatId, chatId)).orderBy(desc(chatMessages.id)).limit(limit);
  return rows.reverse().map(toChat);
}

export async function addChat(db: DB, chatId: string, role: 'user' | 'assistant', content: string, addedCount = 0, actions = ''): Promise<ChatMessage> {
  const [r] = await db.insert(chatMessages).values({ chatId, role, content, addedCount, actions: actions.slice(0, 1000) }).returning();
  await db.update(chats).set({ updatedAt: sql`now()` }).where(eq(chats.id, chatId));
  return toChat(r);
}

// ---------------------------------------------------------------- layout

export async function putLayout(db: DB, list: WinLayout[]) {
  for (const l of list) {
    await db
      .insert(windowLayout)
      .values({ ...l, updatedAt: sql`now()` })
      .onConflictDoUpdate({
        target: windowLayout.key,
        set: { x: l.x, y: l.y, w: l.w, h: l.h, open: l.open, z: l.z, updatedAt: sql`now()` },
      });
  }
}

export async function getLayout(db: DB): Promise<WinLayout[]> {
  return (await db.select().from(windowLayout)).map(toLayout);
}

// ---------------------------------------------------------------- whole-desk reads

export async function getState(db: DB): Promise<DeskState> {
  const cursor = await dbNow(db);
  const its = await liveItems(db);
  const entries = await liveEntries(db);
  const nts = await liveNotes(db);
  const als = await liveAlarms(db);
  const prj = await liveProjects(db);
  const [st, chatList, layout] = [await getSettings(db), await listChats(db), await getLayout(db)];
  return { items: its, entries, notes: nts, alarms: als, projects: prj, settings: st, chats: chatList, layout, cursor: cursor.toISOString() };
}

/** Everything that changed since `since` — including deletions, so other devices drop them too. */
export async function getDelta(db: DB, since: Date): Promise<DeskDelta> {
  const cursor = await dbNow(db);
  const lower = new Date(since.getTime() - OVERLAP_MS);
  const changed = await db.select().from(items).where(gt(items.syncedAt, lower));
  const changedEntries = await db.select().from(timeEntries).where(gt(timeEntries.syncedAt, lower));
  const changedNotes = await db.select().from(notes).where(gt(notes.syncedAt, lower));
  const changedAlarms = await db.select().from(alarms).where(gt(alarms.syncedAt, lower));
  const changedProjects = await db.select().from(projects).where(gt(projects.syncedAt, lower));
  const [s] = await db
    .select()
    .from(settings)
    .where(and(eq(settings.id, 1), gt(settings.syncedAt, lower)));
  const touched = await db.select({ id: chats.id }).from(chats).where(gt(chats.updatedAt, lower)).limit(1);
  const [cleared] = await db.select({ at: settings.chatClearedAt }).from(settings).where(eq(settings.id, 1));
  const chatsChanged = touched.length > 0 || !!(cleared?.at && cleared.at > lower);
  return {
    items: changed.map(toItem),
    entries: changedEntries.map(toEntry),
    notes: changedNotes.map(toNote),
    alarms: changedAlarms.map(toAlarm),
    projects: changedProjects.map(toProject),
    settings: s ? toSettings(s) : null,
    chats: chatsChanged ? await listChats(db) : null,
    cursor: cursor.toISOString(),
  };
}

// ---------------------------------------------------------------- planner context

/** Open items from 14 days ago to 60 days ahead (plus undated), and anything finished in the last 7 days. */
export async function plannerItems(db: DB, today: string, from: string, to: string): Promise<Item[]> {
  const weekAgo = new Date(Date.now() - 7 * 864e5);
  const rows = await db
    .select()
    .from(items)
    .where(
      and(
        isNull(items.deletedAt),
        or(
          and(eq(items.done, false), or(isNull(items.date), and(sql`${items.date} >= ${from}`, sql`${items.date} <= ${to}`))),
          and(eq(items.done, true), gt(items.doneAt, weekAgo)),
        ),
      ),
    )
    .orderBy(asc(items.date), asc(items.time))
    .limit(200);
  void today;
  return rows.map(toItem);
}

// ---------------------------------------------------------------- backup

export async function exportAll(db: DB): Promise<Backup> {
  const all = (await db.select().from(items).orderBy(asc(items.createdAt))).map(toItem);
  const st = await getSettings(db);
  const chat = (await db.select().from(chatMessages).orderBy(asc(chatMessages.id))).map(toChat);
  return {
    app: 'sol-desk',
    version: 1,
    exportedAt: new Date().toISOString(),
    items: all,
    entries: (await db.select().from(timeEntries).orderBy(asc(timeEntries.startedAt))).map(toEntry),
    notes: (await db.select().from(notes).orderBy(asc(notes.createdAt))).map(toNote),
    alarms: (await db.select().from(alarms).orderBy(asc(alarms.at))).map(toAlarm),
    projects: (await db.select().from(projects).orderBy(asc(projects.position), asc(projects.createdAt))).map(toProject),
    settings: { theme: st.theme, sound: st.sound, css: st.css, deskWord: st.deskWord },
    chat,
    chats: await listChats(db),
    layout: await getLayout(db),
    saved: (await db.select().from(savedArticles).orderBy(asc(savedArticles.savedAt))).map((r) => toSaved(r, true)),
  };
}

export class ImportError extends Error {}

/**
 * Restore a backup. Every item in the file is written as it is in the file (and wins over the
 * server's copy, including bringing back deleted ones). Items not in the file are left alone.
 */
export async function importBackup(db: DB, raw: unknown): Promise<{ items: number; entries: number; notes: number; alarms: number; projects: number; skipped: number }> {
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { items?: unknown }).items)) {
    throw new ImportError('Not a desk backup: expected an "items" list.');
  }
  const data = raw as { items: unknown[]; settings?: unknown; chat?: unknown; layout?: unknown };
  const now = new Date();
  const good: Item[] = [];
  let skipped = 0;
  for (const r of data.items) {
    const p = ItemIn.safeParse(normalizeImportedItem(r, now));
    if (p.success) good.push(p.data);
    else skipped++;
  }
  await pushItems(db, good, { force: true, now });

  let entriesIn = 0;
  if (Array.isArray((raw as { entries?: unknown }).entries)) {
    const ok: TimeEntry[] = [];
    for (const r of (raw as { entries: unknown[] }).entries) {
      const p = EntryIn.safeParse(normalizeImportedEntry(r, now));
      if (p.success) ok.push(p.data);
      else skipped++;
    }
    await pushEntries(db, ok, { force: true, now });
    entriesIn = ok.length;
  }

  let alarmsIn = 0;
  if (Array.isArray((raw as { alarms?: unknown }).alarms)) {
    const ok: Alarm[] = [];
    for (const r of (raw as { alarms: unknown[] }).alarms) {
      const p = AlarmIn.safeParse(normalizeImportedEntry(r, now));
      if (p.success) ok.push(p.data);
      else skipped++;
    }
    await pushAlarms(db, ok, { force: true, now });
    alarmsIn = ok.length;
  }

  let notesIn = 0;
  if (Array.isArray((raw as { notes?: unknown }).notes)) {
    const ok: Note[] = [];
    for (const r of (raw as { notes: unknown[] }).notes) {
      const p = NoteIn.safeParse(normalizeImportedEntry(r, now));
      if (p.success) ok.push(p.data);
      else skipped++;
    }
    await pushNotes(db, ok, { force: true, now });
    notesIn = ok.length;
  }

  const s = data.settings as
    | { p1?: { name?: unknown; notes?: unknown }; p2?: { name?: unknown; notes?: unknown }; theme?: unknown; sound?: unknown; css?: unknown; deskWord?: unknown }
    | undefined;
  if (s && typeof s === 'object') {
    const patch = SettingsPatchIn.safeParse({ theme: s.theme, sound: s.sound, css: s.css, deskWord: s.deskWord });
    if (patch.success) await patchSettings(db, patch.data);
  }

  // Project folders. Backups made before folders could be added keep the first two in settings.p1 / p2.
  let projectsIn = 0;
  const rawProjects = (raw as { projects?: unknown }).projects;
  const prj: Project[] = [];
  if (Array.isArray(rawProjects)) {
    for (const r of rawProjects) {
      const p = ProjectIn.safeParse(normalizeImportedEntry(r, now));
      if (p.success) prj.push(p.data);
      else skipped++;
    }
  } else if (s && typeof s === 'object') {
    (['p1', 'p2'] as const).forEach((k, i) => {
      const old = s[k];
      if (!old || typeof old !== 'object') return;
      const p = ProjectIn.safeParse({ id: k, name: old.name, notes: old.notes, color: PALETTE[i], position: i, updatedAt: now.toISOString() });
      if (p.success) prj.push(p.data);
    });
  }
  if (prj.length) {
    await pushProjects(db, prj, { force: true, now });
    projectsIn = prj.length;
  }

  const chatsIn = (raw as { chats?: unknown }).chats;
  if (Array.isArray(chatsIn)) {
    for (const c of chatsIn as Partial<ChatInfo>[]) {
      if (!c || typeof c.id !== 'string' || !ID_RE.test(c.id)) continue;
      const at = c.updatedAt && !Number.isNaN(Date.parse(c.updatedAt)) ? new Date(c.updatedAt) : now;
      await db.insert(chats).values({ id: c.id, title: chatTitle(String(c.title ?? '')), updatedAt: at }).onConflictDoNothing();
    }
  }
  if (Array.isArray(data.chat)) {
    const have = new Set((await db.select().from(chatMessages)).map((m) => m.createdAt.toISOString() + m.role + m.content));
    const known = new Set((await db.select({ id: chats.id }).from(chats)).map((c) => c.id));
    // Messages from older backups (no chat) go into one "Imported chat".
    let orphanChat: string | null = null;
    for (const m of data.chat as Partial<ChatMessage>[]) {
      if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string') continue;
      const at = m.createdAt && !Number.isNaN(Date.parse(m.createdAt)) ? new Date(m.createdAt) : now;
      if (have.has(at.toISOString() + m.role + m.content)) continue;
      let chatId = typeof m.chatId === 'string' && known.has(m.chatId) ? m.chatId : null;
      if (!chatId) chatId = orphanChat ??= (await createChat(db, 'Imported chat')).id;
      await db.insert(chatMessages).values({ chatId, role: m.role, content: m.content.slice(0, 20000), addedCount: Math.max(0, Number(m.addedCount) || 0), actions: String(m.actions ?? '').slice(0, 1000), createdAt: at });
    }
  }

  if (Array.isArray(data.layout)) {
    const ls = data.layout.map((l) => LayoutIn.safeParse(l)).filter((p) => p.success).map((p) => p.data!);
    if (ls.length) await putLayout(db, ls);
  }

  const saved = (raw as { saved?: unknown }).saved;
  if (Array.isArray(saved)) {
    for (const x of saved as Partial<SavedArticle>[]) {
      const feed = feedUrl(String(x?.feed ?? ''));
      if (!x || !feed || typeof x.id !== 'string' || !/^[0-9a-f]{16}$/.test(x.id) || typeof x.link !== 'string' || !/^https?:\/\/\S+$/.test(x.link)) continue;
      const at = new Date(String(x.savedAt ?? ''));
      await saveArticle(
        db,
        {
          id: x.id,
          feed,
          link: x.link.slice(0, 2000),
          title: String(x.title ?? '').slice(0, 300) || 'Untitled',
          subtitle: String(x.subtitle ?? '').slice(0, 280),
          author: String(x.author ?? '').slice(0, 120),
          sourceTitle: String(x.sourceTitle ?? '').slice(0, 200),
          sourceImage: /^https:\/\//.test(String(x.sourceImage ?? '')) ? String(x.sourceImage).slice(0, 2000) : '',
          image: /^https:\/\//.test(String(x.image ?? '')) ? String(x.image).slice(0, 2000) : '',
          date: Number.isNaN(new Date(String(x.date ?? '')).getTime()) ? '' : new Date(String(x.date)).toISOString(),
        },
        // A backup file could have been edited by hand, so the HTML is cleaned again on the way in.
        sanitizeArticle(String(x.html ?? '')),
        Number.isNaN(at.getTime()) ? undefined : at,
      );
    }
  }

  return { items: good.length, entries: entriesIn, notes: notesIn, alarms: alarmsIn, projects: projectsIn, skipped };
}

// ---------------------------------------------------------------- feed.app saved articles

type SavedRow = typeof savedArticles.$inferSelect;

function toSaved(r: SavedRow, withHtml = false): SavedArticle {
  const a: SavedArticle = {
    id: r.id,
    feed: r.feed,
    link: r.link,
    title: r.title,
    subtitle: r.subtitle,
    author: r.author,
    sourceTitle: r.sourceTitle,
    sourceImage: r.sourceImage,
    image: r.image,
    date: r.date,
    savedAt: r.savedAt.toISOString(),
  };
  if (withHtml) a.html = r.html;
  return a;
}

/** Saved articles, newest first, without their HTML. */
export async function listSaved(db: DB): Promise<SavedArticle[]> {
  const { html: _html, ...cols } = getTableColumns(savedArticles);
  void _html;
  const rows = await db.select(cols).from(savedArticles).orderBy(desc(savedArticles.savedAt));
  return rows.map((r) => toSaved({ ...r, html: '' }));
}

export async function getSaved(db: DB, id: string): Promise<SavedArticle | null> {
  const [r] = await db.select().from(savedArticles).where(eq(savedArticles.id, id));
  return r ? toSaved(r, true) : null;
}

/** Saves (or re-saves) an article. `html` must already be cleaned with sanitizeArticle. */
export async function saveArticle(db: DB, item: FeedItem, html: string, savedAt?: Date): Promise<SavedArticle> {
  const row = { ...item, html, ...(savedAt ? { savedAt } : {}) };
  await db
    .insert(savedArticles)
    .values(row)
    .onConflictDoUpdate({ target: savedArticles.id, set: { ...row, savedAt: savedAt ?? new Date() } });
  return (await getSaved(db, item.id))!;
}

export async function unsaveArticle(db: DB, id: string) {
  await db.delete(savedArticles).where(eq(savedArticles.id, id));
}
