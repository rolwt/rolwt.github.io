// Turns a pasted chart into the team's layout: a key line, headings, and number chords over words.
import { isChordText, HEADING, NOTE } from "./parse-song.js";
import { isLetterChord, toNumbers, innerBrackets } from "./letters.js";
import { escapeHtml } from "./render-song.js";

// Each chord goes back to its column, or one space after the one before if that one grew.
function convert(line, key) {
  let out = "";
  for (const m of line.matchAll(/\S+/g)) {
    const token = isLetterChord(m[0]) ? toNumbers(innerBrackets(m[0]), key) : m[0];
    out = out.padEnd(Math.max(m.index, out ? out.length + 1 : 0)) + token;
  }
  return out;
}

const chordLine = (line) => {
  const text = line.replace(NOTE, " ");
  return isChordText(text, isLetterChord) || isChordText(text);
};

// Spaced out and at least half chords, yet not a chord line: probably one that could not be read.
const suspicious = (line) => {
  const words = line.match(/\S+/g) ?? [];
  return /\S {2,}\S/.test(line) && words.filter((w) => isLetterChord(w) || isChordText(w)).length * 2 >= words.length;
};

const tabs = (line) => line.replace(/([^\t]*)\t/g, (_, before) => before + " ".repeat(8 - (before.length % 8)));

export function toPreview(pasted, key) {
  const lines = pasted.replace(/\r\n?/g, "\n").replace(/\u00a0/g, " ").split("\n").map((l) => tabs(l).trimEnd());
  const own = lines.findIndex((l) => /^\s*key\s*:/i.test(l));
  if (own >= 0) lines.splice(own, 1);
  while (lines.length && !lines[0]) lines.shift();
  while (lines.length && !lines.at(-1)) lines.pop();
  let chordLines = 0, unread = 0;
  const out = lines.map((line) => {
    const heading = HEADING.exec(line.trim().replace(/^\[(.*?)\]/, "$1"));
    if (heading) {
      const [, name, extra, , rest] = heading;
      if (!rest) return name + extra;
      if (chordLine(rest)) { chordLines++; return `${name}${extra}: ${convert(rest, key)}`; }
    }
    if (chordLine(line)) { chordLines++; return convert(line, key); }
    if (suspicious(line)) unread++;
    return line;
  });
  return { text: [`Key: ${key}`, "", ...out].join("\n"), chordLines, unread };
}

// The preview as the same kind of HTML the songs have, so it is read and shown like any other.
export function previewToHtml(text) {
  return text.replace(/\r\n?/g, "\n").split("\n").map((raw) => {
    const line = tabs(raw).trimEnd();
    if (!line) return "<p></p>";
    const chords = chordLine(line) && isChordText(line.replace(NOTE, " "));
    const style = chords ? "font-family:monospace;font-weight:700;color:#0000ff"
      : HEADING.test(line.trim()) ? "font-family:monospace;font-weight:700"
      : `font-family:${suspicious(line) ? "unread" : "monospace"}`;
    return `<p><span style="${style}">${escapeHtml(line)}</span></p>`;
  }).join("");
}
