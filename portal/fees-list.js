// Reads a fees list pasted from a chat: one person a line, a tick for paid, or an amount for everything they owe.
const TICK = /[\u2705\u2714\u2611]\uFE0F?/u, POUNDS = /£\s*(\d[\d,]*(?:\.\d{1,2})?)/;
export const pence = raw => { const t = String(raw).trim().replace(/^£\s*/, "").replace(/,/g, ""); if (!/^\d+(\.\d{1,2})?$/.test(t)) return null; const n = Math.round(+t * 100); return n > 0 && n <= 100000 ? n : null; };
const plain = s => s.normalize("NFD").toLowerCase().replace(/[^a-z]/g, "");
export const guestKey = name => "x_" + plain(name);

export function readList(text) {
  const out = { title: "", standard: {}, rows: [], unused: [] };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim(); if (!line) continue;
    if (POUNDS.test(line) && /\b(monthly|yellow|red card)\b/i.test(line)) {
      for (const part of line.split(/,(?!\d)|;|&|\band\b/i)) { const k = /yellow/i.test(part) ? "yellow" : /\bred\b/i.test(part) ? "red" : /monthly/i.test(part) ? "monthly" : "", n = pence(part.match(POUNDS)?.[1] || ""); if (k && n) out.standard[k] = n; }
      continue;
    }
    const paid = TICK.test(line), found = line.match(POUNDS), amount = found ? pence(found[1]) : null;
    const name = line.replace(new RegExp(TICK, "gu"), " ").replace(/\([^)]*\)/g, " ").replace(/£\s*[\d,.]+/g, " ").replace(/\b(total|owes|paid)\b/gi, " ").replace(/^\s*(?:\d+[.)]|[-*•])\s*/, "").replace(/[\s:,–-]+$/, "").replace(/\s+/g, " ").trim();
    if (!out.rows.length && !out.title && !paid && !found && /\b(fees?|subs|payments?)\b/i.test(name)) { out.title = name.slice(0, 60); continue; }
    if (!plain(name) || name.split(" ").length > 5 || /\bplayers\b/i.test(name)) { out.unused.push(line); continue; }
    out.rows.push({ name, paid, amount });
  }
  return out;
}

function gap(a, b) {   // how many letters differ
  let row = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i++) { const next = [i]; for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] !== b[j - 1])); row = next; }
  return row[b.length];
}
// The person a name most likely means, or null when it isn't clear. People are { key, name }.
export function matchName(name, people) {
  const a = plain(name), close = people.map(p => ({ p, d: gap(a, plain(p.name)) / Math.max(a.length, plain(p.name).length) })).sort((x, y) => x.d - y.d);
  if (close[0]?.d <= .2 && !(close[1]?.d === close[0].d)) return close[0].p;
  const w = name.split(" ").map(plain).filter(Boolean), only = l => l.length === 1 ? l[0] : null, parts = p => p.name.split(" ").map(plain);
  if (w.length === 1) return only(people.filter(p => parts(p)[0] === w[0]));
  return only(people.filter(p => { const q = parts(p); return q.at(-1) === w.at(-1) && (q[0].includes(w[0]) || w[0].includes(q[0])); }));   // a short first name, same surname
}
