// Pace only the new suffix. A reconnect, correction or large backlog catches up immediately.
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function smallAppend(previous: string, text: string) {
  return text.length > previous.length && text.length - previous.length <= 160 && text.startsWith(previous);
}

export function readingFrames(previous: string, text: string) {
  if (!smallAppend(previous, text)) return;
  const ends = Array.from(graphemes.segment(text.slice(previous.length)),
    ({ index, segment }) => previous.length + index + segment.length);
  if (ends.length < 2) return;
  // Spread a usual server batch over the next few paints, with no accumulated queue.
  const duration = Math.min(135, ends.length * 38);
  return (elapsed: number) => {
    const index = Math.floor(Math.max(0, elapsed) / duration * ends.length);
    return index >= ends.length - 1 ? text : text.slice(0, ends[index]);
  };
}

// Blank lines inside code, display math and loose lists belong to the same block.
// Reference definitions and HTML can change earlier blocks, so keep those documents intact.
export function readingBlocks(text: string) {
  if (!/\n\r?\n/.test(text) || /^ {0,3}(?:\[.+?\]:|<)/m.test(text)) return [text];
  const blocks: string[] = [];
  let start = 0, fence = "", math = "";
  for (const match of text.matchAll(/^([^\n]*)\n/gm)) {
    const line = match[1].trim();
    if (fence) {
      if (line.startsWith(fence) && !line.replaceAll(fence[0], "")) fence = "";
      continue;
    }
    const marker = /^(`{3,}|~{3,})/.exec(line);
    if (marker && !math) { fence = marker[0]; continue; }
    if (math) {
      if (line.endsWith(math)) math = "";
      continue;
    }
    if (line.startsWith("$$") && !line.slice(2).includes("$$")) math = "$$";
    if (line.startsWith("\\[") && !line.endsWith("\\]")) math = "\\]";
    if (line || math) continue;
    const next = match.index + match[0].length;
    if (next === text.length || /^(?:\s|>|(?:[-*+]|\d+[.)])(?:\s|$))/.test(text.slice(next))) continue;
    blocks.push(text.slice(start, match.index).trimEnd());
    start = next;
  }
  blocks.push(text.slice(start));
  return blocks;
}

// Keep partial source IDs and unfinished TeX out of the preview. The saved answer is untouched.
export function readingPreview(tail: string) {
  if (/^ *[`~]{3}/m.test(tail)) return tail;
  let closing = "", start = 0;
  for (const token of tail.matchAll(/`+|\\[()\[\]$\\]|\$\$?/g)) {
    const symbol = token[0];
    if (closing) {
      if (symbol === closing) closing = "";
    } else {
      if (symbol === "\\(") closing = "\\)";
      else if (symbol === "\\[") closing = "\\]";
      else if (symbol.startsWith("$") || symbol.startsWith("`")) closing = symbol;
      start = token.index;
    }
  }
  if (closing && !closing.startsWith("`")) {
    const rest = tail.slice(start + closing.length);
    if (closing !== "$" || !/^[\s\d]/.test(rest)) return tail.slice(0, start);
  }
  return tail.replace(/(\[[^\]\n]*\])\([^)\n]*$/, "$1");
}
