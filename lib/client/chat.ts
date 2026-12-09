'use client';

import type { Alarm, ChatInfo, ChatMessage, Item, Note, Project, Settings, TimeEntry } from '@/lib/shared/types';
import { closeWin, isPhone, loadChatMessages, lockNow, openWin, receiveRecords, receiveSettings, rememberChat, setGeo, showDesktop, toast } from './actions';
import { call } from './api';
import { snd } from './sound';
import { S, setDesk, type WinKey } from './store';

type Changed = { items?: Item[]; entries?: TimeEntry[]; notes?: Note[]; alarms?: Alarm[]; projects?: Project[]; settings?: Settings };
type PlannerEvent =
  | { type: 'text'; text: string }
  | ({ type: 'changed' } & Changed)
  | { type: 'added'; items: Item[] }
  | { type: 'ui'; action: 'open' | 'close' | 'desktop' | 'lock' | 'place'; window?: WinKey; x?: number; y?: number; w?: number; h?: number }
  | { type: 'done'; user: ChatMessage; assistant: ChatMessage; chat: ChatInfo }
  | { type: 'error'; error: string };

const timeZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
};

/** Ask the planner. The reply streams in; anything it changes (items, alarms, timer, notes, settings, windows) updates live. */
export async function ask(q: string) {
  if (S().chatBusy || !q.trim()) return;
  openWin('chat');
  setDesk({ chatBusy: true, live: { q, text: '' } });
  snd('click');

  let added = 0;
  // Things the planner deletes can be brought back with Undo, like your own deletes.
  const removed: Item[] = [];
  const fail = (error: string) => setDesk((s) => ({ live: { ...(s.live ?? { q, text: '' }), error } }));

  try {
    const res = await fetch('/api/planner', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ message: q, tz: timeZone(), chatId: S().chatId ?? undefined }),
    });
    if (res.status === 401) {
      fail('Your desk locked. Unlock it and ask again.');
      lockNow('enter');
      return;
    }
    if (!res.ok || !res.body) {
      const b = await res.json().catch(() => ({}));
      fail(b?.error || 'Something went wrong. Try again in a moment.');
      return;
    }

    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    let finished = false;
    const handle = (ev: PlannerEvent) => {
      if (ev.type === 'text') setDesk((s) => ({ live: s.live ? { ...s.live, text: s.live.text + ev.text } : s.live }));
      else if (ev.type === 'changed' || ev.type === 'added') {
        const cur = S().items;
        for (const it of ev.items ?? []) if (it.deletedAt && cur[it.id]) removed.push(cur[it.id]);
        const fresh = (ev.items ?? []).filter((it) => !it.deletedAt && !cur[it.id]).length;
        if (fresh) added += fresh;
        receiveRecords(ev);
        if (ev.type === 'changed' && ev.settings) receiveSettings(ev.settings);
        if (fresh) setDesk((s) => ({ live: s.live ? { ...s.live, added } : s.live }));
      } else if (ev.type === 'ui') {
        if (ev.action === 'open' && ev.window) openWin(ev.window);
        else if (ev.action === 'close' && ev.window) closeWin(ev.window);
        else if (ev.action === 'place' && ev.window) {
          openWin(ev.window, { silent: true });
          // Phones show one full-screen window at a time, so there's nothing to move.
          const g = S().geo[ev.window];
          if (g && !isPhone()) setGeo(ev.window, { x: ev.x ?? g.x, y: ev.y ?? g.y, w: ev.w ?? g.w, h: ev.h ?? g.h });
        }
        else if (ev.action === 'desktop') showDesktop();
        else if (ev.action === 'lock') setTimeout(() => lockNow('enter'), 1200);
      } else if (ev.type === 'done') {
        finished = true;
        rememberChat(ev.chat.id);
        setDesk((s) => ({
          chatId: ev.chat.id,
          chats: [ev.chat, ...s.chats.filter((c) => c.id !== ev.chat.id)],
          chat: (s.chatId === ev.chat.id ? [...s.chat, ev.user, ev.assistant] : [ev.user, ev.assistant]).slice(-60),
          live: null,
        }));
        snd('msg');
      } else if (ev.type === 'error') {
        finished = true;
        fail(ev.error);
      }
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const data = chunk
          .split('\n')
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trimStart())
          .join('\n');
        if (data) {
          try {
            handle(JSON.parse(data));
          } catch {
            /* ignore a malformed frame */
          }
        }
      }
    }
    if (!finished) fail('The reply was cut off. Try again.');
  } catch {
    fail('Couldn’t reach the planner — check your connection.');
  } finally {
    setDesk({ chatBusy: false });
    if (removed.length) {
      setDesk({ lastDeleted: { kind: 'items', recs: removed } });
      toast(`Planner deleted ${removed.length} item${removed.length > 1 ? 's' : ''}`, true);
    } else if (added) toast(`Planner added ${added} item${added > 1 ? 's' : ''}`);
  }
}

// ---------------------------------------------------------------- chats

const focusInput = () => setTimeout(() => (document.querySelector('#w-chat .cin input') as HTMLInputElement | null)?.focus(), 30);

/** Start a fresh chat. It's saved (and named after the first message) when you send something. */
export function newChat() {
  if (S().chatBusy) return;
  rememberChat(null);
  setDesk({ chatId: null, chat: [], live: null });
  openWin('chat');
  snd('click');
  focusInput();
}

export function openChat(id: string) {
  if (S().chatBusy || S().chatId === id) return;
  rememberChat(id);
  setDesk({ chatId: id, chat: [], live: null });
  snd('tick');
  void loadChatMessages(id);
}

export async function renameChat() {
  const s = S();
  const c = s.chats.find((x) => x.id === s.chatId);
  if (!c) return;
  const title = window.prompt('Name this chat', c.title)?.trim();
  if (!title || title === c.title) return;
  setDesk({ chats: s.chats.map((x) => (x.id === c.id ? { ...x, title } : x)) });
  const r = await call<{ chat: ChatInfo }>('/api/chats', { method: 'PATCH', body: JSON.stringify({ id: c.id, title }) });
  if (r.ok) setDesk((st) => ({ chats: st.chats.map((x) => (x.id === c.id ? r.data.chat : x)) }));
  else {
    setDesk((st) => ({ chats: st.chats.map((x) => (x.id === c.id ? c : x)) }));
    toast('Couldn’t rename the chat — check your connection');
  }
}

export async function deleteChat() {
  const s = S();
  const c = s.chats.find((x) => x.id === s.chatId);
  if (!c || s.chatBusy) {
    // A new chat that was never sent has nothing to delete.
    if (!c) newChat();
    return;
  }
  if (!window.confirm(`Delete the chat “${c.title}”? Its messages are removed for good.`)) return;
  const rest = s.chats.filter((x) => x.id !== c.id);
  const next = rest[0]?.id ?? null;
  rememberChat(next);
  setDesk({ chats: rest, chatId: next, chat: [], live: null });
  snd('del');
  if (next) void loadChatMessages(next);
  const r = await call(`/api/chats?id=${encodeURIComponent(c.id)}`, { method: 'DELETE' });
  if (!r.ok) {
    setDesk((st) => ({ chats: [c, ...st.chats.filter((x) => x.id !== c.id)] }));
    toast('Couldn’t delete the chat — check your connection');
  }
}
