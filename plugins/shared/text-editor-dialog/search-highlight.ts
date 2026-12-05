/** A search match uses UTF-16 offsets, as do textarea selections and CodeMirror. */
export interface SearchMatch {
  start: number;
  end: number;
}

/**
 * Decorate the existing escaped HTML without disturbing syntax spans or source offsets.
 * Only lines containing a match are parsed, so large logs keep their cheap plain rendering.
 */
export function highlightSearchLines(
  renderedLines: string[],
  text: string,
  matches: readonly SearchMatch[],
  activeIndex: number,
): string[] {
  if (matches.length === 0) return renderedLines;
  const sourceLines = text.split('\n');
  const result = [...renderedLines];
  let lineStart = 0;
  let matchCursor = 0;

  for (let lineIndex = 0; lineIndex < sourceLines.length; lineIndex++) {
    const lineLength = sourceLines[lineIndex]?.length ?? 0;
    const lineEnd = lineStart + lineLength;
    while (matchCursor < matches.length && matches[matchCursor]!.end <= lineStart) matchCursor++;

    const segments: Array<{ start: number; end: number; index: number }> = [];
    for (let index = matchCursor; index < matches.length && matches[index]!.start < lineEnd; index++) {
      const match = matches[index]!;
      const start = Math.max(match.start, lineStart) - lineStart;
      const end = Math.min(match.end, lineEnd) - lineStart;
      if (end > start) segments.push({ start, end, index });
    }

    if (segments.length > 0) {
      const holder = document.createElement('div');
      holder.innerHTML = renderedLines[lineIndex] ?? '';
      const walker = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT);
      const nodes: Text[] = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);

      let column = 0;
      for (const node of nodes) {
        const value = node.data;
        const nodeEnd = column + value.length;
        const relevant = segments.filter((segment) => segment.start < nodeEnd && segment.end > column);
        if (relevant.length > 0) {
          const fragment = document.createDocumentFragment();
          let cursor = 0;
          for (const segment of relevant) {
            const start = Math.max(segment.start - column, cursor);
            const end = Math.min(segment.end - column, value.length);
            if (start > cursor) fragment.append(document.createTextNode(value.slice(cursor, start)));
            const mark = document.createElement('span');
            mark.className = segment.index === activeIndex ? 'search-match active' : 'search-match';
            mark.dataset.searchIndex = String(segment.index);
            mark.textContent = value.slice(start, end);
            fragment.append(mark);
            cursor = end;
          }
          if (cursor < value.length) fragment.append(document.createTextNode(value.slice(cursor)));
          node.replaceWith(fragment);
        }
        column = nodeEnd;
      }
      result[lineIndex] = holder.innerHTML;
    }
    lineStart = lineEnd + 1;
  }
  return result;
}
