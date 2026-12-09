// The desk's custom look: extra CSS the planner writes ("make the last ten days green") and the ASCII word.

export const MAX_CSS = 20_000;
export const MAX_WORD = 16;
export const DEFAULT_WORD = 'sol.';

/**
 * Make custom CSS safe to put in a <style> element: it can restyle anything on the desk, but it can't
 * load anything from elsewhere (url(), image-set(), @import) or close the style element.
 * Backslash escapes are removed so none of that can be spelled in disguise (e.g. `\75 rl(`).
 */
export function cleanCss(css: string): string {
  return css
    .replace(/\\/g, '')
    .replace(/<\/?\s*style/gi, '')
    .replace(/<!--|-->/g, '')
    .replace(/@import\b[^;]*;?/gi, '')
    .replace(/@namespace\b[^;]*;?/gi, '')
    .replace(/\b(?:url|image-set|-webkit-image-set|image|src|cross-fade|-webkit-cross-fade|element|-moz-element)\s*\(/gi, 'blocked(')
    .replace(/expression\s*\(|javascript:|behavior\s*:|-moz-binding/gi, 'blocked')
    .slice(0, MAX_CSS)
    .trim();
}

/** The ASCII word: one short line, never empty. */
export const cleanWord = (w: string) => w.replace(/\s+/g, ' ').trim().slice(0, MAX_WORD) || DEFAULT_WORD;
