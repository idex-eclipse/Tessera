import { describe, expect, it } from 'vitest';

import { highlightKlipperLines, highlightPlainLines, toRenderLines } from '../highlight';
import { highlightSearchLines } from '../search-highlight';

// Rendered text must retain its source offsets while decorations add nested spans.
describe('search highlight rendering', () => {
  it('marks every exact plain-text match and distinguishes the selected one', () => {
    const text = '<tag> & <tag>\n';
    const lines = toRenderLines(highlightPlainLines(text), text);
    const result = highlightSearchLines(lines, text, [{ start: 0, end: 5 }, { start: 8, end: 13 }], 1);
    const holder = document.createElement('div');
    holder.innerHTML = result.join('');

    const marks = [...holder.querySelectorAll('.search-match')];
    expect(marks.map((mark) => mark.textContent)).toEqual(['<tag>', '<tag>']);
    expect(marks.map((mark) => mark.classList.contains('active'))).toEqual([false, true]);
    expect(holder.textContent).toBe(`${text}\u200b`);
    expect(result.at(-1)).toBe('\u200b');
  });

  it('keeps Klipper token spans when one match crosses their boundaries', () => {
    const text = 'gcode:\n  M104 S200';
    const start = text.indexOf('104 S2');
    const lines = toRenderLines(highlightKlipperLines(text), text);
    const result = highlightSearchLines(lines, text, [{ start, end: start + 6 }], 0);
    const holder = document.createElement('div');
    holder.innerHTML = result.join('');

    const marks = [...holder.querySelectorAll('.search-match')];
    expect(marks.map((mark) => mark.textContent).join('')).toBe('104 S2');
    expect(marks.length).toBeGreaterThan(1);
    expect(marks.every((mark) => mark.classList.contains('active'))).toBe(true);
    expect(holder.querySelector('.tok-cmd')).not.toBeNull();
    expect(holder.textContent).toBe(text);
  });

  it('returns unmodified HTML when the search is cleared', () => {
    const text = 'one\ntwo';
    const lines = toRenderLines(highlightPlainLines(text), text);
    expect(highlightSearchLines(lines, text, [], -1)).toBe(lines);
  });
});
