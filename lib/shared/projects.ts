// Project folders: ids, ordering and colours. Shared by the desk, the server and the planner.
import { uid } from './ids';
import { WINDOW_KEYS, type Project } from './types';

/** 'p1', 'p2', or 'p' + a random id. Never clashes with a built-in window key. */
export const PROJECT_ID_RE = /^p[A-Za-z0-9_-]{1,63}$/;
const APP_KEYS = new Set<string>(WINDOW_KEYS);

export const newProjectId = () => 'p' + uid();
export const isProjectKey = (k: string) => PROJECT_ID_RE.test(k) && !APP_KEYS.has(k);

/** The most project folders the desk keeps (enough for anyone, small enough for the menus). */
export const MAX_PROJECTS = 24;

/** Colours for new folders, in the order they're handed out. The first two are the original folders'. */
export const PALETTE = ['#ffc93c', '#ff6fc1', '#4cc9f0', '#2fd06a', '#b388ff', '#ff8a3d', '#4c6bff', '#ff4a3a', '#00c2a8', '#c0ca33'];

export const HEX_RE = /^#[0-9a-fA-F]{6}$/;

/** Folders in desk order. */
export function sortProjects(list: Iterable<Project>): Project[] {
  return [...list].filter((p) => !p.deletedAt).sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt));
}

/** The first palette colour no live folder uses yet. */
export function nextColor(list: Project[]): string {
  const used = new Set(list.filter((p) => !p.deletedAt).map((p) => p.color.toLowerCase()));
  return PALETTE.find((c) => !used.has(c)) ?? PALETTE[list.length % PALETTE.length];
}

export const nextPosition = (list: Project[]) => list.reduce((m, p) => Math.max(m, p.position + 1), 0);

/** Named colours the planner (or Sol) might use, mapped to the desk's own shades. */
const NAMED: Record<string, string> = {
  yellow: '#ffc93c',
  gold: '#ffc93c',
  pink: '#ff6fc1',
  blue: '#4c6bff',
  'light blue': '#4cc9f0',
  sky: '#4cc9f0',
  cyan: '#4cc9f0',
  green: '#2fd06a',
  purple: '#b388ff',
  violet: '#b388ff',
  lavender: '#b388ff',
  orange: '#ff8a3d',
  red: '#ff4a3a',
  teal: '#00c2a8',
  lime: '#c0ca33',
  white: '#f2f2f2',
  grey: '#9e9e9e',
  gray: '#9e9e9e',
  black: '#2a2a2a',
  brown: '#8d5a3b',
};

/** "#ABC", "#aabbcc" or a colour name → "#aabbcc"; null if it isn't a colour. */
export function toHex(v: string): string | null {
  const s = v.trim().toLowerCase();
  if (HEX_RE.test(s)) return s;
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(s);
  if (short) return '#' + short[1] + short[1] + short[2] + short[2] + short[3] + short[3];
  return NAMED[s] ?? null;
}

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** Black or white text, whichever reads better on `hex`. */
export function inkOn(hex: string): string {
  if (!HEX_RE.test(hex)) return '#111';
  const [r, g, b] = rgb(hex).map((c) => {
    const x = c / 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  });
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  // Contrast against #111 vs #fff; pick the higher.
  return (lum + 0.05) / 0.0555 >= 1.05 / (lum + 0.05) ? '#111' : '#fff';
}

/** A darker shade (amt 0–1) for the folder's back flap. */
export function darken(hex: string, amt = 0.22): string {
  if (!HEX_RE.test(hex)) return hex;
  return '#' + rgb(hex).map((c) => Math.round(c * (1 - amt)).toString(16).padStart(2, '0')).join('');
}

/**
 * A project by id or by name (case and spacing ignored) — the planner sometimes says the name.
 * '' means "no project". Returns undefined when nothing matches.
 */
export function findProject(list: Project[], v: string): Project | null | undefined {
  const s = v.trim();
  if (!s) return null;
  const live = list.filter((p) => !p.deletedAt);
  const norm = (x: string) => x.toLowerCase().replace(/\s+/g, ' ').trim();
  return live.find((p) => p.id === s) ?? live.find((p) => norm(p.name) === norm(s));
}
