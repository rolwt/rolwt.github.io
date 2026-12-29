// What the admin typed, as the smallest set of changes to the song's lines.

// The pairs [i, j] of a and b, in order, with the greatest total weight.
function align(a, b, weight) {
  const w = a.map((x) => b.map((y) => weight(x, y)));
  const best = Array.from({ length: a.length + 1 }, () => new Float64Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], w[i][j] && w[i][j] + best[i + 1][j + 1]);
  const pairs = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (w[i][j] && best[i][j] === w[i][j] + best[i + 1][j + 1]) pairs.push([i++, j++]);
    else if (best[i][j] === best[i + 1][j]) i++;
    else j++;
  }
  return pairs;
}
const equal = (x, y) => (x === y ? 1 : 0);
// Letters and chords count for more than spaces, so a chord that moves keeps its look and the spaces change.
const kept = (x, y) => (x !== y ? 0 : x === " " ? 1 : 2);
const alike = (x, y) => { const share = (2 * align([...x], [...y], equal).length) / ([...x].length + [...y].length); return share >= 0.5 ? share : 0; };
// Calls gap(i, i2, j, j2) for each stretch between pairs.
function gaps(pairs, a, b, gap) {
  let i = 0, j = 0;
  for (const [x, y] of [...pairs, [a.length, b.length]]) { if (x > i || y > j) gap(i, x, j, y); i = x + 1; j = y + 1; }
}

function within(from, to, start) {
  const a = [...from], b = [...to], ops = [];
  const size = (i) => a.slice(0, i).join("").length;
  gaps(align(a, b, kept), a, b, (i, i2, j, j2) => {
    let add = b.slice(j, j2).join("");
    if (i === 0 && i2 === 0 && a.length) add += a[i2++]; // retype the first character, so what goes before it looks like it
    ops.push({ at: start + size(i), del: size(i2) - size(i), add });
  });
  return ops;
}

export function changes(from, to) {
  const a = from.split("\n"), b = to.split("\n"), ops = [], starts = [];
  let at = 0;
  for (const line of a) { starts.push(at); at += line.length + 1; }
  const drop = (i, i2) => ops.push(i2 < a.length ? { at: starts[i], del: starts[i2] - starts[i], add: "" } : { at: starts[i] - 1, del: from.length - starts[i] + 1, add: "" });
  const lines = (i, i2, j, j2) => {
    while (i < i2 && j < j2) ops.push(...within(a[i], b[j++], starts[i++]));
    if (i < i2) drop(i, i2);
    if (j < j2) { const text = b.slice(j, j2).join("\n"); ops.push(i ? { at: starts[i - 1] + a[i - 1].length, del: 0, add: "\n" + text } : { at: 0, del: 0, add: text + "\n" }); }
  };
  gaps(align(a, b, equal), a, b, (i, i2, j, j2) => {
    const x = a.slice(i, i2), y = b.slice(j, j2);
    let p = i, q = j;
    for (const [m, n] of align(x, y, alike)) { lines(p, i + m, q, j + n); ops.push(...within(x[m], y[n], starts[i + m])); p = i + m + 1; q = j + n + 1; }
    lines(p, i2, q, j2);
  });
  return ops;
}

// The song's lines with the changes made, each new character looking like its neighbour in the file will.
export function applyChanges(lines, ops) {
  const chars = lines.flatMap((line) => [...line.runs.flatMap((run) => run.text.split("").map((ch) => ({ ch, run }))), { ch: "\n", line }]);
  for (const { at, del, add } of ops.toReversed()) {
    const near = chars.slice(0, at + del).findLast((c) => c.run) ?? chars.find((c) => c.run);
    const { line } = chars.slice(at).find((c) => c.line);
    chars.splice(at, del, ...add.split("").map((ch) => (ch === "\n" ? { ch, line } : { ch, run: near.run })));
  }
  const out = [];
  let runs = [];
  for (const { ch, run, line } of chars) {
    if (line) { out.push({ ...line, runs, unsafe: line.unsafe || runs.some((r) => r.text.includes("\t")) }); runs = []; }
    else if (runs.at(-1)?.from === run) runs.at(-1).text += ch;
    else runs.push({ ...run, text: ch, from: run });
  }
  return out;
}

// The song file spaces with tabs, which the app's copy shows as some spaces. Where the two differ for that
// reason, or null if they differ for any other.
export function tabGaps(doc, app) {
  const gaps = [], blank = /[ \t\u00ad]*/y, spaces = / */y;
  const run = (re, text, at) => { re.lastIndex = at; return re.exec(text)[0]; };
  let i = 0, j = 0;
  while (i < doc.length) {
    const d = run(blank, doc, i);
    if (/[\t\u00ad]/.test(d)) {
      const a = run(spaces, app, j);
      if (d !== a) gaps.push({ d: i, dn: d.length, a: j, an: a.length });
      i += d.length; j += a.length;
    } else if (doc[i++] !== app[j++]) return null;
  }
  return j === app.length ? gaps : null;
}

// Changes made to the app's text, as changes to the Doc's. A tab stays unless its spacing is what changed.
export function forDoc({ doc, text, gaps }, typed) {
  const groups = [];
  for (let { at, del, add } of changes(text, typed)) {
    const near = (spacing) => gaps.filter((g) => (spacing ? g.a <= at + del && g.a + g.an >= at : g.a < at + del && g.a + g.an > at));
    if (near(true).length) {
      let was = text.slice(at, at + del);
      while (was && add && was[0] === add[0]) { was = was.slice(1); add = add.slice(1); at++; }
      while (was && add && was.at(-1) === add.at(-1)) { was = was.slice(0, -1); add = add.slice(0, -1); }
      del = was.length;
      if (!del && !add) continue;
    }
    const hit = near(!/[^ ]/.test(add + text.slice(at, at + del)));
    const start = Math.min(at, ...hit.map((g) => g.a)), end = Math.max(at + del, ...hit.map((g) => g.a + g.an));
    const last = groups.at(-1);
    if (last && start < last.end) { last.end = Math.max(last.end, end); last.ops.push({ at, del, add }); }
    else groups.push({ start, end, ops: [{ at, del, add }] });
  }
  const place = (p) => gaps.reduce((n, g) => (g.a < p && g.a + g.an <= p ? n + g.dn - g.an : n), p);
  const ops = groups.map(({ start, end, ops: parts }) => {
    let add = "", from = start;
    for (const o of parts) { add += text.slice(from, o.at) + o.add; from = o.at + o.del; }
    return { at: place(start), del: place(end) - place(start), add: add + text.slice(from, end) };
  });
  return { ops, to: ops.reduceRight((t, o) => t.slice(0, o.at) + o.add + t.slice(o.at + o.del), doc) };
}
