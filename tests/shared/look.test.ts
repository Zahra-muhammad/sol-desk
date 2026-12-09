import { describe, expect, it } from 'vitest';
import { MAX_CSS, cleanCss, cleanWord } from '@/lib/shared/look';
import { darken, findProject, inkOn, nextColor, toHex } from '@/lib/shared/projects';

describe('custom look CSS', () => {
  it('keeps ordinary rules', () => {
    const css = '#w-calendar .dc[data-date="2026-11-30"]{background:#2fd06a33 !important}\n:root.dk{--desk:#101820}';
    expect(cleanCss(css)).toBe(css);
  });

  it('cannot load anything from elsewhere or leave the style element', () => {
    const out = cleanCss(
      '@import url("https://x.test/a.css"); .a{background:url(https://x.test/p.png)} .b{background:image-set("https://x.test/i.png" 1x)} .c{background:\\75 rl(https://x.test)} </style><script>alert(1)</script>',
    );
    expect(out).not.toMatch(/@import|url\(|image-set\(|\\|<\/style/i);
    expect(out).toContain('blocked(');
  });

  it('is capped in length', () => {
    expect(cleanCss('a{}'.repeat(MAX_CSS)).length).toBeLessThanOrEqual(MAX_CSS);
  });

  it('desk word is one short line, never empty', () => {
    expect(cleanWord('  hello\nworld ')).toBe('hello world');
    expect(cleanWord('   ')).toBe('sol.');
    expect(cleanWord('x'.repeat(40))).toHaveLength(16);
  });
});

describe('folder colours and lookup', () => {
  const t = '2026-11-18T00:00:00.000Z';
  const f = (id: string, name: string, color: string, deletedAt: string | null = null) => ({ id, name, color, notes: '', position: 0, createdAt: t, updatedAt: t, deletedAt });

  it('reads hex and colour names', () => {
    expect(toHex('#ABC')).toBe('#aabbcc');
    expect(toHex('Green')).toBe('#2fd06a');
    expect(toHex('sparkly')).toBeNull();
  });

  it('picks readable text and a darker flap', () => {
    expect(inkOn('#ffc93c')).toBe('#111');
    expect(inkOn('#1d1d8f')).toBe('#fff');
    expect(darken('#ffc93c')).toBe('#c79d2f');
  });

  it('hands out the next unused colour, and finds folders by id or name', () => {
    const list = [f('p1', 'Atlas', '#ffc93c'), f('p2', 'Bloom  Studio', '#ff6fc1'), f('p3', 'Gone', '#4cc9f0', t)];
    expect(nextColor(list)).toBe('#4cc9f0');
    expect(findProject(list, 'p2')?.name).toBe('Bloom  Studio');
    expect(findProject(list, 'bloom studio')?.id).toBe('p2');
    expect(findProject(list, '')).toBeNull();
    expect(findProject(list, 'Gone')).toBeUndefined();
  });
});
