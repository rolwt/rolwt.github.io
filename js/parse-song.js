import { htmlToLines, lineText } from "./html-lines.js";
import { WIDTHS } from "./widths.js";

const NUMERAL = "(?:[1-7](?![0-8]|\\d\\d)|VII|VI|V|IV|III|II|I|vii|vi|v|iv|iii|ii|i)";
export const QUALITY = "(?:ma(?:j)?|min|sus|add|dim|aug|m|M|°|ø|\\+|[b#♭♯]?\\d{1,2}|[b#♭♯])*";
const CHORD = new RegExp(`^(?:N\\.?C\\.?|[b#♭♯]?${NUMERAL}${QUALITY}(?:/[b#♭♯]?${NUMERAL}${QUALITY})?)$`);
const MARK = /^(?:-|–|—|\||,|\/+|\.+|x\d+|\d+x|\(x\d+\)|\(\d+x\))$/i;
// Short remarks written on a chord line; they stay with the chords.
export const NOTE = /\((?:drone|repeat)\)|\([^()]*\s[^()]*\)|\bmodulate\b|\*/gi;
export const HEADING = /^(intro|verse|pre-?chorus|chorus|bridge|tag|refrain|interlude|instrumental|turnaround|vamp|hook|coda|ending|outro)((?:\s*\d+)?(?:\s*\(?(?:x\s*\d+|\d+\s*x)\)?)?)\s*(:?)\s*(.*)$/i;

export function isChord(token) {
  const t = token.replace(/^\((.*)\)$/, "$1").replace(/^[([|]+|[)\]|,]+$/g, "");
  return CHORD.test(t) || (/[-–]/.test(t) && t.split(/[-–]/).every((p) => CHORD.test(p)));
}

const tokens = (text) => [...text.matchAll(/\S+/g)].map((m) => ({ text: m[0], index: m.index }));
export const isChordText = (text, chord = isChord) => {
  const t = tokens(text);
  return t.some((x) => chord(x.text)) && t.every((x) => chord(x.text) || MARK.test(x.text));
};

// Chords joined by a dash ("IV - V") stay together as one group.
function groups(text) {
  const out = [];
  let joining = false;
  for (const t of tokens(text)) {
    const dash = /^[-–—]$/.test(t.text);
    const last = out.at(-1);
    if (last && (joining || dash) && (dash ? isChord(last.text.split(" ").at(-1)) : true)) last.text += " " + t.text;
    else out.push({ ...t });
    joining = dash;
  }
  return out;
}

const coloured = (line) => line.runs.every((r) => !r.text.trim() || (r.color !== "#000000" && r.color !== "#ffffff"));
const bold = (line) => line.runs.every((r) => !r.text.trim() || r.bold);

function classify(line) {
  const text = lineText(line).trim();
  if (!text) return { kind: "gap" };
  if (line.runs[0].font === "unread") return { kind: "original", line }; // a pasted line the import could not read
  const heading = HEADING.exec(text);
  if (heading && bold(line)) {
    const [, name, extra, colon, rest] = heading;
    if (!rest) return { kind: "heading", name: name + extra };
    if ((colon || groups(rest).length > 1 || /[-–|]/.test(rest)) && isChordText(rest)) return { kind: "heading", name: name + extra, chords: groups(rest).map((g) => g.text) };
  }
  if (isChordText(text.replace(NOTE, " "))) {
    // A lone "I" or number is not a chord unless it is styled like a chord.
    const onlyI = tokens(text).every((t) => t.text === "I" || /^[1-7]$/.test(t.text));
    return { kind: onlyI && !bold(line) && !coloured(line) ? "lyric" : "chords", line };
  }
  if (bold(line) && coloured(line) && tokens(text).some((t) => isChord(t.text))) return { kind: "original", line };
  return { kind: "lyric", line };
}

// Left edge of every character, in points; null if the line cannot be measured safely.
function positions(line) {
  if (line.unsafe) return null;
  const xs = [];
  let x = line.indentPt;
  for (const run of line.runs) {
    if (run.font === "monospace") { // imported songs: every character is as wide as the next
      for (let i = 0; i < run.text.normalize("NFC").length; i++) xs.push(x++);
      continue;
    }
    const widths = WIDTHS[run.font.toLowerCase()]?.[run.bold ? "bold" : "regular"];
    if (!widths) return null;
    for (const ch of run.text.normalize("NFC")) {
      const w = widths[ch];
      if (w === undefined) return null;
      for (let i = 0; i < ch.length; i++) xs.push(x);
      x += w * run.sizePt * (run.vertical ? 0.6 : 1);
    }
  }
  xs.push(x);
  return xs;
}

function pair(chordLineSrc, lyricLine) {
  const chordText = lineText(chordLineSrc).normalize("NFC");
  const raw = lineText(lyricLine).normalize("NFC");
  const cx = positions(chordLineSrc), lx = positions(lyricLine);
  if (!cx || !lx) return { type: "original", lines: [chordText, raw] };
  const lead = raw.length - raw.trimStart().length;
  const lyric = raw.trim();
  const chords = groups(chordText).map(({ text, index }) => {
    const x = cx[index];
    let at = 0;
    while (at < raw.length && Math.abs(lx[at + 1] - x) <= Math.abs(lx[at] - x)) at++;
    while (at < raw.length && raw[at] === " ") at++;
    return { text, at: Math.min(Math.max(at - lead, 0), lyric.length) };
  });
  return { type: "pair", chords, lyric };
}

export const parseSong = (title, html) => parseLines(title, htmlToLines(html));

export function parseLines(title, lines) {
  const filled = lines.filter((l) => lineText(l).trim()).slice(0, 6);
  const keyLineSrc = filled.find((l) => /^\s*key\s*:/i.test(lineText(l)));
  const keyLine = keyLineSrc ? lineText(keyLineSrc).trim().replace(/\s+/g, " ") : "";
  const start = keyLineSrc ? lines.indexOf(keyLineSrc) + 1 : 0;
  const subtitle = lines.slice(0, Math.max(start - 1, 0)).map((l) => lineText(l).trim().replace(/\s+/g, " ")).filter(Boolean).join(" · ");
  const song = {
    title, subtitle, keyLine,
    key: /key\s*:\s*([A-G][b#♭♯]?m?)(?![A-Za-z])/i.exec(keyLine)?.[1] ?? null,
    bpm: Number(/(\d+(?:\.\d+)?)\s*bpm/i.exec(keyLine)?.[1]) || null,
    time: /(?:^|[^\d/])(\d{1,2}\/\d{1,2})(?![\d/])/.exec(keyLine)?.[1] ?? null,
    sections: [],
  };
  let section = { name: "", rows: [] };
  const close = () => {
    while (section.rows.at(-1)?.type === "gap") section.rows.pop();
    if (section.name || section.rows.length) song.sections.push(section);
  };
  const items = lines.slice(start).map(classify);
  for (let i = 0; i < items.length; i++) {
    const item = items[i], rows = section.rows;
    if (item.kind === "heading") {
      close();
      section = { name: item.name, rows: item.chords ? [{ type: "chords", chords: item.chords }] : [] };
    } else if (item.kind === "gap") {
      if (rows.length && rows.at(-1).type !== "gap") rows.push({ type: "gap" });
    } else if (item.kind === "original") {
      rows.push({ type: "original", lines: [lineText(item.line)] });
    } else if (item.kind === "lyric") {
      rows.push({ type: "lyric", lyric: lineText(item.line).trim() });
    } else if (items[i + 1]?.kind === "lyric") {
      rows.push(pair(item.line, items[++i].line));
    } else {
      rows.push({ type: "chords", chords: groups(lineText(item.line)).map((g) => g.text) });
    }
  }
  close();
  return song;
}
