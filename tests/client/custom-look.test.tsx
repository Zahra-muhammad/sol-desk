// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CustomLook } from '@/components/CustomLook';
import { initialDesk, setDesk } from '@/lib/client/store';
import { DEFAULT_SETTINGS } from '@/lib/shared/types';

const style = () => document.getElementById('custom-look');

beforeEach(() => setDesk({ ...initialDesk(), locked: false, settings: { ...DEFAULT_SETTINGS, css: '.row{color:red}' } }));
afterEach(() => {
  cleanup();
  style()?.remove();
});

describe('custom look', () => {
  it('puts the CSS on the page as text, and updates it live', () => {
    render(<CustomLook />);
    expect(style()?.textContent).toBe('.row{color:red}');
    act(() => setDesk({ settings: { ...DEFAULT_SETTINGS, css: '</style><b>x</b>.a{background:url(https://x.test/a)}' } }));
    expect(style()?.textContent).not.toMatch(/<\/style|url\(/);
    expect(document.querySelector('b')).toBeNull();
  });

  it('is off while locked and when the look is cleared', () => {
    render(<CustomLook />);
    act(() => setDesk({ locked: true }));
    expect(style()).toBeNull();
    act(() => setDesk({ locked: false }));
    expect(style()).not.toBeNull();
    act(() => setDesk({ settings: { ...DEFAULT_SETTINGS, css: '' } }));
    expect(style()).toBeNull();
  });
});
