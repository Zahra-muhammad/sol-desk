import 'server-only';
import type Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { shiftDay, zonedParts } from '@/lib/shared/dates';
import { uid } from '@/lib/shared/ids';
import { fmtDur, totals } from '@/lib/shared/time';
import { findProject, sortProjects } from '@/lib/shared/projects';
import type { Alarm, Item, Note, Project, Settings, TimeEntry } from '@/lib/shared/types';

export const TIME_ZONE = 'Asia/Dubai';
export const DEFAULT_MODEL = 'claude-sonnet-5-5';

export const SYSTEM_PROMPT = `You are the planning assistant inside Sol's personal desktop planner. Sol is a designer and frontend developer in Dubai who juggles several projects at once, and wants help planning days, weeks and months and remembering everything.

Be a warm, direct planning coach. Keep answers short and scannable: a one-line take first, then a few bullets or a simple time-blocked schedule with one line per block (HH:MM – task). Work from the planner data below. Suggest realistic blocks with breaks, protect focus time, and point out clashes, overdue items and anything that looks forgotten. If something you need is missing, ask one short question.

You can act on everything in the desk with your tools: calendar items (to-dos, events, meetings), alarms and countdowns, the time tracker, the notebook, project folders (make new ones, rename them, recolour them, edit their notes, delete them), the theme and sound, the big ASCII word, where windows sit and which are open, and how anything on the desk looks (set_custom_css). Act when Sol asks you to do something, for example "add…", "move my 3pm to 5", "mark the invoice done", "set a timer till 4pm", "start tracking bazaar", "write a note…", "make another project folder called Atlas", "switch to light mode" or "open my notebook". Sol wants changes made, not explained: when the request is clear enough, do it straight away with the tools instead of describing how Sol could do it. When you propose a plan, offer to add it rather than adding it unasked. To change or delete something that already exists, use its id from the planner data, and never make up an id. If it isn't clear which thing Sol means, ask one short question instead of guessing. Only delete when Sol clearly asks. Only say you did something after the tool succeeded, and confirm it in one short line.

Looks: when Sol asks to change how something looks ("make the last ten days green", "bigger text in my to-do list", "make meetings purple", "hide the clocks"), write CSS with set_custom_css (mode "append" unless you're redoing it). Work out concrete dates from today's date in the planner data, and target them with [data-date="YYYY-MM-DD"] selectors. If it's unclear which window Sol means, pick the likeliest one, do it, and say which you changed. Prefer soft tints that keep text readable, scope rules to one window with #w-<key> so nothing else changes by accident, and add !important when overriding a colour that's set inline (folder colours on chips and calendar dots). To undo a look, rewrite the custom CSS without those rules (mode "replace"). The current custom CSS is in the planner data.

UI map (selectors you can style):
- Desk: #desk (background), #ascii (the big word, coloured by --ascii and --green), #icons .ic[data-k="<window key>"] (desktop icons), #menu (top bar), #task (taskbar), #startm (start menu).
- Every window: .win; one window: #w-<key> where key is today, calendar, meetings, todo, future, chat, timer, notes, alarms, activity, feed, or a folder id (#w-p1). Parts: .tb (title bar), .wt (title text), .bd (body), .ft (footer).
- Rows in today/to-do/future/folders/calendar day list: .row with [data-type="task|event|meeting"], [data-date], [data-done], [data-late] (overdue to-do), [data-project="<folder id>"]; inside: .key (to-do checkbox, .key.on = done), .tm (time), .ti (title), .pj (folder chip), .due (date, .due.late).
- calendar.app month grid: .dc[data-date] day cells (.dc.td today, .dc.sl selected, .dc.out other month, .dc[data-past]); .dc i coloured dots (.task, .event, .meeting).
- activity.app (the GitHub-style activity graph): .hm-grid i[data-date] squares, .l0–.l4 activity levels.
- timer.app (time tracker): .tclock (big clock), .row.te[data-date] tracked sessions, .tw (week totals).
- meetings.txt: .mt[data-date] cards. notebook: .nlist (page list), .ned (editor). planner.chat: .msg.u (Sol), .msg.b (you).
- Colour variables (set on :root): --desk, --win (window background), --bar (menu/taskbar), --ink (text), --mut (muted text), --line (borders), --chip, --hov, --ev (events, blue), --mt (meetings, red), --ok (green), --ascii, --green. They use light-dark(); to change one theme only, scope to :root.lite (light) or :root.dk (dark).

Alarms and the time tracker are different things. A timer that rings ("timer till 4pm", "25 minute timer", "remind me at 9", "wake me…") is set_alarm. Tracking how long Sol works on something ("start tracking", "clock in", "stop the timer" while tracking) is start_timer or stop_timer.

Format replies as plain text: short paragraphs, "- " bullets and **bold** for emphasis. No headings, tables or code blocks.`;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;

export const AddItemsIn = z.object({
  items: z
    .array(
      z.object({
        type: z.enum(['task', 'event', 'meeting']),
        title: z.string().trim().min(1).max(500),
        date: z.string().optional(),
        time: z.string().optional(),
        dur: z.number().optional(),
        /** A project folder id or name, or '' for none. */
        project: z.string().max(80).optional(),
        notes: z.string().max(5000).optional(),
      }),
    )
    .min(1)
    .max(20),
});

const validDay = (d?: string) => {
  if (!d || !DAY.test(d)) return null;
  const t = new Date(d + 'T00:00:00Z');
  return !Number.isNaN(t.getTime()) && t.toISOString().startsWith(d) ? d : null;
};

/** Turn validated tool input into planner items. `projects` resolves a folder given by id or name. */
export function toolItemsToItems(input: z.infer<typeof AddItemsIn>, now = new Date(), projects: Project[] = []): Item[] {
  const stamp = now.toISOString();
  return input.items.map((x) => {
    const time = x.time && HM.test(x.time) && x.type !== 'task' ? x.time : null;
    const dur = Number.isFinite(x.dur) && x.dur! > 0 ? Math.round(x.dur!) : x.type === 'meeting' ? 30 : x.type === 'event' ? 60 : 0;
    return {
      id: uid(),
      type: x.type,
      title: x.title.slice(0, 140),
      date: validDay(x.date),
      time,
      dur,
      project: x.project ? (findProject(projects, x.project)?.id ?? null) : null,
      done: false,
      doneAt: null,
      month: false,
      with: '',
      link: '',
      notes: x.notes ?? '',
      createdAt: stamp,
      updatedAt: stamp,
      deletedAt: null,
    };
  });
}

/** Today (in Sol's time zone) and the window of items the planner sees: 14 days back to 60 days ahead. */
export function plannerWindow(now = new Date(), tz = TIME_ZONE) {
  const z = zonedParts(now, tz);
  return { ...z, from: shiftDay(z.day, -14), to: shiftDay(z.day, 60) };
}

const oneLine = (s: string, n: number) => s.replace(/\s+/g, ' ').trim().slice(0, n);

/** Time tracked in the last 7 days, per project, and any timer running now. */
function timeLines(entries: TimeEntry[], projects: Project[], now: Date, tz: string): string {
  const from = now.getTime() - 7 * 864e5;
  const recent = entries.filter((e) => !e.deletedAt && Date.parse(e.startedAt) >= from);
  const { total, byProject } = totals(recent, new Date(from), now.getTime(), new Set(projects.map((p) => p.id)));
  const run = recent.find((e) => !e.endedAt) ?? entries.find((e) => !e.endedAt && !e.deletedAt);
  const name = (id: string | null) => projects.find((p) => p.id === id)?.name;
  const parts = [
    ...projects.filter((p) => byProject[p.id]).map((p) => `${p.name} ${fmtDur(byProject[p.id])}`),
    byProject.none && `no project ${fmtDur(byProject.none)}`,
  ].filter(Boolean);
  const runLine = run
    ? `\nTimer running now: "${oneLine(run.label, 100) || 'no label'}"${name(run.project) ? ` (${name(run.project)})` : ''} since ${zonedParts(new Date(run.startedAt), tz).time}.`
    : '';
  return `Time tracked in the last 7 days: ${total ? `${fmtDur(total)} — ${parts.join(', ')}` : 'none yet'}.${runLine}`;
}

/** Alarms still to come (or ringing now), with ids so the planner can cancel them. */
function alarmLines(alarms: Alarm[], now: Date, tz: string): string {
  const today = zonedParts(now, tz).day;
  return alarms
    .filter((a) => !a.deletedAt && !a.dismissedAt && Date.parse(a.at) > now.getTime() - 60 * 60e3)
    .sort((a, b) => a.at.localeCompare(b.at))
    .slice(0, 30)
    .map((a) => {
      const z = zonedParts(new Date(a.at), tz);
      const when = z.day === today ? z.time : `${z.day} ${z.time}`;
      const state = Date.parse(a.at) <= now.getTime() ? ' (ringing now)' : '';
      return `- [${a.id}] ${when}${state}${a.label ? ' — ' + oneLine(a.label, 120) : ''}`;
    })
    .join('\n');
}

/** The planner data block sent with every message. Ids let the planner change or delete existing things. */
export function contextBlock(
  items: Item[],
  settings: Settings,
  now = new Date(),
  extra: { entries?: TimeEntry[]; notes?: Note[]; alarms?: Alarm[]; projects?: Project[]; tz?: string } = {},
): string {
  const tz = extra.tz ?? TIME_ZONE;
  const projects = sortProjects(extra.projects ?? []);
  const w = plannerWindow(now, tz);
  const noteRows = (extra.notes ?? [])
    .slice(0, 10)
    .map((n) => `- [${n.id}] ${oneLine(n.title, 100) || 'Untitled'}: ${oneLine(n.body, 300) || '(empty)'}`);
  const pn = (p: Item['project']) => projects.find((x) => x.id === p)?.name ?? '-';
  const projectRows = projects.map((p) => `- [${p.id}] "${oneLine(p.name, 80)}" colour ${p.color}${p.notes.trim() ? ` — notes: ${oneLine(p.notes, 600)}` : ''}`);
  const rows = items
    .slice(0, 150)
    .map((x) =>
      [
        x.id,
        x.type === 'task' ? 'to-do' : x.type,
        x.month && x.date ? x.date.slice(0, 7) + ' (any day that month)' : x.date || 'no date (someday)',
        x.time || '-',
        x.dur || '-',
        pn(x.project),
        x.done ? 'done' : x.date && x.date < w.day && x.type === 'task' ? 'open, OVERDUE' : 'open',
        oneLine(x.title, 140),
        [x.with && 'with ' + x.with, oneLine(x.notes, 200)].filter(Boolean).join('; ') || '-',
      ].join(' | '),
    );
  return `--- Planner data ---
Now: ${w.weekday} ${w.day} ${w.time} (Sol's time zone: ${tz}).
Theme: ${settings.theme}. Sound: ${settings.sound ? 'on' : 'off'}. Desk word: "${settings.deskWord}".
Custom CSS now: ${settings.css ? '\n' + settings.css.slice(0, 6000) + (settings.css.length > 6000 ? '\n…(cut off)' : '') : '(none)'}
Project folders (id, name, colour, notes) — each is a folder on the desk and a window you can open by its id:
${projectRows.join('\n') || '(no project folders)'}
Items from ${w.from} to ${w.to}, plus undated ones and anything finished in the last 7 days
(id | type | date | time | minutes | project | status | title | details):
${rows.join('\n') || '(nothing planned yet)'}
${timeLines(extra.entries ?? [], projects, now, tz)}
Alarms and countdowns:
${alarmLines(extra.alarms ?? [], now, tz) || '(none set)'}
Notebook (most recently edited first):
${noteRows.join('\n') || '(no notes yet)'}
--- End of planner data ---`;
}

/** Server-side refusal fallback is available on these models (beta `server-side-fallback-2026-07-01`). */
export function fallbackParams(model: string): { betas: Anthropic.Beta.AnthropicBeta[]; fallbacks: 'default' } | Record<string, never> {
  return /^claude-(sonnet-5-5|opus-5|opus-5-5|fable-5)/.test(model)
    ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }
    : {};
}
