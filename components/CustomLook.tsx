'use client';

import { useEffect, useState } from 'react';
import { useDesk } from '@/lib/client/store';
import { cleanCss } from '@/lib/shared/look';

/**
 * Puts the planner's custom CSS on the page (as text, never as HTML). It's left off while the desk is
 * locked — so it can never hide or restyle the lock screen — and when the address ends in ?safe, a way
 * back in if a look ever makes the desk unusable.
 */
export function CustomLook() {
  const css = useDesk((s) => s.settings.css);
  const locked = useDesk((s) => s.locked);
  const [safe, setSafe] = useState(false);
  useEffect(() => setSafe(new URLSearchParams(location.search).has('safe')), []);
  const on = !!css && !locked && !safe;

  useEffect(() => {
    let el = document.getElementById('custom-look') as HTMLStyleElement | null;
    if (!on) {
      el?.remove();
      return;
    }
    if (!el) {
      el = document.createElement('style');
      el.id = 'custom-look';
      document.head.appendChild(el);
    }
    el.textContent = cleanCss(css);
  }, [on, css]);

  return null;
}
