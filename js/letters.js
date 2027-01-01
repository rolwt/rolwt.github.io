import { isChord, QUALITY } from "./parse-song.js";

export const KEYS = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
const LETTERS = "CDEFGAB";
const NATURAL = [0, 2, 4, 5, 7, 9, 11];
const ROMAN = ["i", "ii", "iii", "iv", "v", "vi", "vii"];
const shift = (mark) => (/[b♭]/.test(mark) ? -1 : /[#♯]/.test(mark) ? 1 : 0);

function note(key, degree, mark) {
  const root = LETTERS.indexOf(key[0]);
  const letter = (root + degree) % 7;
  const pitch = NATURAL[root] + shift(key.slice(1)) + NATURAL[degree] + shift(mark);
  const off = ((pitch - NATURAL[letter] + 18) % 12) - 6;
  return LETTERS[letter] + (off < 0 ? "b".repeat(-off) : "#".repeat(off));
}

function part(text, key, bass) {
  const m = /^([b#♭♯]?)(VII|VI|V|IV|III|II|I|vii|vi|v|iv|iii|ii|i)(.*)$/.exec(text);
  if (!m) return text;
  const [, mark, numeral, quality] = m;
  const minor = !bass && numeral === numeral.toLowerCase() && !/^(m(?!aj)|dim|°|ø)/.test(quality);
  return note(key, ROMAN.indexOf(numeral.toLowerCase()), mark) + (minor ? "m" : "") + quality;
}

export function toLetters(text, key) {
  if (!KEYS.includes(key)) return text;
  return text.replace(/[^\s()|,\-–—]+/g, (token) =>
    isChord(token) ? token.split("/").map((p, i) => part(p, key, i > 0)).join("/") : token);
}

// The other way, for pasted charts: letter chords to numbers counted from a major key.
const LETTER_CHORD = new RegExp(`^(?:N\\.?C\\.?|[A-G][b#♭♯]?${QUALITY}(?:/[A-G][b#♭♯]?)?)$`);
export const innerBrackets = (token) => token.replace(/(?<=[A-Za-z0-9#♭♯°ø+])\(([^()]*)\)/g, "$1");

export function isLetterChord(token) {
  const t = innerBrackets(token).replace(/^\((.*)\)$/, "$1").replace(/^[([|]+|[)\]|,]+$/g, "");
  return LETTER_CHORD.test(t) || (/[-–]/.test(t) && t.split(/[-–]/).every((x) => LETTER_CHORD.test(x)));
}

function number(text, key, bass) {
  const m = /^([A-G])([b#♭♯]?)(.*)$/.exec(text);
  if (!m) return text;
  const [, letter, mark, suffix] = m;
  const root = LETTERS.indexOf(key[0]), at = LETTERS.indexOf(letter);
  const semis = (NATURAL[at] + shift(mark) - NATURAL[root] - shift(key.slice(1)) + 24) % 12;
  let degree = NATURAL.indexOf(semis), sign = "";
  if (degree < 0) {
    degree = (at - root + 7) % 7;
    const off = ((semis - NATURAL[degree] + 18) % 12) - 6;
    if (Math.abs(off) === 1) sign = off < 0 ? "b" : "#";
    else { degree = NATURAL.indexOf(semis + 1); sign = "b"; }
  }
  const minor = !bass && /^(?:min|m(?!aj|a\d|a$))/.exec(suffix)?.[0] || "";
  const lower = !bass && (minor || /^(dim|°|ø)/.test(suffix));
  return sign + (lower ? ROMAN[degree] : ROMAN[degree].toUpperCase()) + suffix.slice(minor.length);
}

export function toNumbers(text, key) {
  return text.replace(/[^\s()|,\-–—]+/g, (token) =>
    isLetterChord(token) && !/^N/.test(token) ? token.split("/").map((p, i) => number(p, key, i > 0)).join("/") : token);
}

// A setlist shows the singer's key, or none: never the one the chart was written in.
export function setlistKeyLine(keyLine, key) {
  const written = /(key\s*:\s*)[A-G][b#♭♯]?m?/i;
  if (!key) return keyLine.replace(written, "").replace(/\s+/g, " ").trim();
  return written.test(keyLine) ? keyLine.replace(written, `$1${key}`) : [`Key: ${key}`, keyLine].filter(Boolean).join(" ");
}
