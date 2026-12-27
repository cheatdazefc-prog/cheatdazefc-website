import { config } from "./config.js";
import * as fb from "./firebase.js";
import { lineupGraphic } from "./lineup.js";
import { readList, matchName, guestKey, pence } from "./fees-list.js";

const TRAINING_DAY = 3, WEEKS = 6;   // 3 = Wednesday
const POS = ["Goalkeeper", "Defender", "Midfielder", "Forward"];
const MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"], WD = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
const say = t => { $("msg").textContent = t; };
const notice = t => { $("notice").textContent = t; $("notice").hidden = !t; };
const show = v => { for (const s of document.querySelectorAll("main>section")) s.hidden = s.id !== "v-" + v; notice(""); $("signout").hidden = v === "login"; };

let club, auth, db, user = null;
let member = null, asked = null, manager = false, owner = false, changing = false;
let answers = {}, sessions = {}, came = {}, training = {}, members = [], requests = [], teams = {}, charges = [], standard = {}, locked = new Set();
let teamSel = null, chargeSel = null, showAll = false;
let tab = "", sel = null, attSel = null, loaded = new Set(), stops = [];

/* ---------- dates and sessions ---------- */
const day = d => { const [y, m, x] = d.split("-").map(Number); return new Date(y, m - 1, x); };
const iso = x => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
const label = e => { const x = day(e.date); return `${WD[x.getDay()]} ${x.getDate()} ${MON[x.getMonth()]}`; };
const today = () => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()); };
const trainingInfo = () => [training.time, training.place].filter(Boolean).join(" · ") || "Time to be confirmed";
function upcoming() {
  const d = today(), out = [];
  d.setDate(d.getDate() + (TRAINING_DAY - d.getDay() + 7) % 7);
  for (let i = 0; i < WEEKS; i++, d.setDate(d.getDate() + 7)) out.push({ id: "t-" + iso(d), date: iso(d), kind: "training", title: "Training", info: trainingInfo() });
  for (const f of club.fixtures) {
    const k = day(f.date), [h, m] = f.ko.split(":").map(Number); k.setHours(h + 2, m);
    if (k > new Date()) out.push({ id: "m-" + f.date, date: f.date, kind: "match", home: f.home, ko: f.ko, title: f.opponent, info: `${f.home ? "Home" : "Away"} · Kick-off ${f.ko} · ${f.venue}` });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}
function pastTraining() {
  const d = today(), out = [];
  d.setDate(d.getDate() - (d.getDay() - TRAINING_DAY + 7) % 7);
  for (const start = new Date(parseInt(club.season), 7, 1); d >= start; d.setDate(d.getDate() - 7)) out.push({ id: "t-" + iso(d), date: iso(d) });
  return out;
}

/* ---------- staff ----------
   Someone let in who isn't in the squad answers under their own number, from 901 up. It isn't a shirt number,
   so they never count in the squad totals, attendance, team picker or fees. */
const STAFF = 900;
const staffNumber = () => Math.max(STAFF, ...members.map(m => m.player || 0), ...Object.keys(answers).map(k => +k.split("_")[1])) + 1;

/* ---------- saving ---------- */
const queue = {};
const save = (path, job) => queue[path] = (queue[path] || Promise.resolve()).then(job).then(() => { say(""); return true; }, () => { say("That didn't save. Check your connection and try again."); return false; });
const at = path => fb.doc(db, path);
const setOrClear = (path, data) => save(path, () => data ? fb.setDoc(at(path), data) : fb.deleteDoc(at(path)));
const mark = (event, player, a) => { const id = `${event}_${player}`;
  return setOrClear("answers/" + id, answers[id] === a ? null : { event, player, answer: a, by: user.uid, at: fb.serverTimestamp() }); };

/* ---------- public top five ----------
   The website may show only the best five attenders, once three sessions have been taken. */
let board, timer = 0;
function best() {
  const there = (e, n) => came[`${e.id}_${n}`], done = pastTraining().filter(e => !sessions[e.id] && club.squad.some(p => there(e, p.number)));
  const run = n => { const i = done.findIndex(e => !there(e, n)); return i < 0 ? done.length : i; };
  const top = done.length < 3 ? [] : club.squad.map(p => ({ player: p.number, pct: Math.round(done.filter(e => there(e, p.number)).length / done.length * 100), run: run(p.number) }))
    .filter(x => x.pct).sort((a, b) => b.pct - a.pct || b.run - a.run || a.player - b.player).slice(0, 5).map(({ player, pct }) => ({ player, pct }));
  return { season: club.season, sessions: top.length ? done.length : 0, top };
}
const flat = b => b ? [b.season, b.sessions, ...b.top.map(x => `${x.player}:${x.pct}`)].join("|") : "";
const shareBest = () => { clearTimeout(timer); timer = setTimeout(() => {
  if (!manager || !["attendance", "sessions", "board"].every(x => loaded.has(x))) return;
  const b = best(); if (flat(b) !== flat(board)) save("board", () => fb.setDoc(at("public/attendance"), b));
}, 1200); };

/* ---------- manager tools ---------- */
const portalLink = () => location.origin + location.pathname;
const chase = e => { const quiet = club.squad.filter(p => !answers[`${e.id}_${p.number}`]).map(p => p.name);
  return `${e.kind === "match" ? "Match v " : ""}${e.title}, ${label(e)}\n${e.info}\n\nStill need an In or Out from:\n${quiet.join("\n")}\n\nTap here to answer: ${portalLink()}`; };
const pickFor = id => ({ start: teams[id]?.start || [], subs: teams[id]?.subs || [] });
const money = p => "£" + (p / 100).toFixed(p % 100 ? 2 : 0);
const direct = job => job().then(() => say(""), () => say("That didn't save. Check your connection and try again."));   // Firestore keeps quick taps in order
function choose(k, n) {
  const t = pickFor(teamSel), was = t[k].includes(n), next = { start: t.start.filter(x => x !== n), subs: t.subs.filter(x => x !== n) };
  if (!was) { if (k === "start" && next.start.length === 11) return say("You've already picked 11. Take someone out first."); next[k].push(n); }
  $("x-graphic").innerHTML = "";
  direct(() => fb.setDoc(at("teams/" + teamSel), { event: teamSel, ...next }));
}
// Fees. A payment has one amount, and a person on it can have their own instead. When a pasted list gives someone's
// whole debt, what they hadn't paid on older payments is marked as moved to the list, so it isn't counted twice.
// The club's usual amounts are kept in charges/standard, where only managers can read them.
const USUAL = { monthly: "Monthly fee", yellow: "Yellow card", red: "Red card" };
const dueOn = (c, o) => o.amount ?? c.amount;
const moved = (n, o) => !o.paid && o.moved ? charges.find(c => c.id === o.moved && c.owed[n]) : null;
const unpaid = (n, skip) => charges.filter(c => c.id !== skip && c.owed[n] && !c.owed[n].paid && !moved(n, c.owed[n]));
const usualDoc = amounts => ({ title: "Usual amounts", amount: amounts.monthly || 1, date: iso(today()), owed: amounts });
// Everyone who can owe money: the squad, and anyone else already on a payment (such as a player who has left).
function payable() {
  const out = club.squad.map(p => ({ key: String(p.number), name: p.name }));
  for (const c of charges) for (const [key, o] of Object.entries(c.owed)) if (!out.some(p => p.key === key)) out.push({ key, name: o.name });
  return out;
}

// Ready-made groups for a new payment: the squad, a picked team, or who came to a recent training session.
function payers() {
  const from = today(); from.setDate(from.getDate() - 28);
  const near = id => day(id.slice(2, 12)) >= from, when = id => label({ date: id.slice(2, 12) });
  const sessions = [...new Set(Object.keys(came).map(k => k.slice(0, 12)))].filter(near);
  return [["", "Pick who pays"], ["all", "Everyone in the squad"], ["none", "I'll add players one by one"],
    ...Object.keys(teams).filter(id => near(id) && teams[id].start.length).sort().reverse().map(id => ["team:" + id, `Team picked for ${when(id)}`]),
    ...sessions.sort().reverse().map(id => ["came:" + id, `Came to training on ${when(id)}`]),
    ...payable().sort((a, b) => a.name.localeCompare(b.name)).map(p => ["p:" + p.key, p.name])];
}
function payersOf(v) {
  if (v === "all") return club.squad; if (v === "none") return [];
  const [kind, id] = v.split(":"), t = pickFor(id);
  if (kind === "p") return payable().filter(p => p.key === id).map(p => ({ number: p.key, name: p.name }));
  return club.squad.filter(p => kind === "team" ? t.start.includes(p.number) || t.subs.includes(p.number) : came[`${id}_${p.number}`]);
}

/* ---------- drawing ---------- */
const seg = (e, p, name) => `<div class="seg" role="group" aria-label="${esc(name)}">${[["in", "In"], ["out", "Out"]].map(([k, t]) =>
  `<button type="button" class="${k}" id="${tab}-${e.id}-${p}-${k}" data-event="${e.id}" data-player="${p}" data-answer="${k}" aria-pressed="${answers[`${e.id}_${p}`] === k}"${sessions[e.id] || !loaded.has("answers") ? " disabled" : ""}>${t}</button>`).join("")}</div>`;
const squadLists = (row, from = club.squad) => `<div class="squad">${POS.map(q => [q, from.filter(p => p.position === q)]).filter(x => x[1].length).map(([q, l]) => `<div><h3>${q}s</h3><ul class="list">${l.map(row).join("")}</ul></div>`).join("")}</div>`;
const pills = (evs, cur, text) => evs.map(e => `<button type="button" id="${tab}-pick-${e.id}" data-pick="${e.id}" aria-pressed="${e.id === cur}">${label(e)}${e.title ? `<span>${esc(e.title)}</span>` : ""}<span>${sessions[e.id] ? "Called off" : text(e)}</span></button>`).join("");
const firstOn = evs => (evs.find(e => !sessions[e.id]) || evs[0])?.id;

const draw = {
  mine() {
    const n = member.player, evs = upcoming(), open = evs.filter(e => !sessions[e.id] && !answers[`${e.id}_${n}`]);
    $("hello").textContent = `Hi ${member.name.split(" ")[0]}`;
    $("todo").textContent = !loaded.has("answers") ? "Loading your answers…" : open.length ? `Next to answer: ${open[0].title === "Training" ? "training" : open[0].title} on ${label(open[0])}.` : "You've answered everything. Thanks!";
    const row = e => { const x = day(e.date); return `<li><div class="date"><strong>${x.getDate()}</strong>${MON[x.getMonth()]}</div><div><b>${esc(e.title)}</b><small>${esc(e.info)}</small>${sessions[e.id] ? `<small class="off">Called off</small>` : ""}</div>${seg(e, n, `${e.title} ${label(e)}`)}</li>`; };
    $("m-train").innerHTML = evs.filter(e => e.kind === "training").map(row).join("");
    $("m-match").innerHTML = evs.filter(e => e.kind === "match").map(row).join("") || `<li class="empty">No fixtures coming up</li>`;
  },
  avail() {
    const evs = upcoming(); const cur = evs.some(e => e.id === sel) ? sel : firstOn(evs), e = evs.find(x => x.id === cur), off = sessions[cur];
    const got = (id, k) => club.squad.filter(p => answers[`${id}_${p.number}`] === k), yes = got(cur, "in"), no = got(cur, "out"), staff = members.filter(m => m.player > STAFF);
    $("a-pick").innerHTML = pills(evs, cur, x => got(x.id, "in").length + " in");
    $("a-detail").innerHTML = `<h2 style="margin-top:0">${esc(e.title)}</h2><p style="margin:0">${label(e)} · ${esc(e.info)}</p>${off ? `<p class="off">Called off</p>` : ""}
      <div class="figs"><div><b>${yes.length}</b>in</div><div><b>${no.length}</b>out</div><div><b>${club.squad.length - yes.length - no.length}</b>no reply</div></div>
      <div class="pos">${POS.map(q => `<span>${q}s in: <strong>${yes.filter(p => p.position === q).length}</strong></span>`).join("")}</div>
      <div class="acts">${!off && yes.length + no.length < club.squad.length ? `<a class="btn wa" target="_blank" rel="noopener" href="${esc("https://wa.me/?text=" + encodeURIComponent(chase(e)))}">Chase on WhatsApp</a>` : ""}<button type="button" data-do="copy" data-event="${cur}">Copy summary for the group chat</button><button type="button" data-do="off" data-event="${cur}">${off ? "Put it back on" : "Call it off"}</button></div>
      ${squadLists(p => `<li><span class="no">${p.number}</span><div><b>${esc(p.name)}</b></div>${seg(e, p.number, p.name)}</li>`)}${staff.length ? `<h3>Staff</h3><p style="margin:0 0 8px">Not counted in the numbers above.</p><ul class="list">${staff.map(m => `<li><span class="no"></span><div><b>${esc(m.name)}</b></div>${seg(e, m.player, m.name)}</li>`).join("")}</ul>` : ""}`;
  },
  att() {
    const evs = pastTraining(); if (!evs.length) { $("t-detail").textContent = "The register opens on the first Wednesday of the season."; return; }
    const cur = evs.some(e => e.id === attSel) ? attSel : firstOn(evs), off = sessions[cur], there = (id, n) => came[`${id}_${n}`];
    const ticks = id => club.squad.filter(p => there(id, p.number)).length, done = evs.filter(e => !sessions[e.id] && ticks(e.id));
    $("t-pick").innerHTML = pills(evs, cur, e => ticks(e.id) ? ticks(e.id) + " there" : "Not taken");
    $("t-detail").innerHTML = `<h2 style="margin-top:0">${label(evs.find(e => e.id === cur))}</h2><p style="margin:0">${off ? `<span class="off">Called off, so it doesn't count</span>` : `${ticks(cur)} of ${club.squad.length} there`}</p>
      ${off ? `<div class="acts"><button type="button" data-do="off" data-event="${cur}">Put it back on</button></div>` : ""}
      ${squadLists(p => { const n = done.filter(e => there(e.id, p.number)).length, said = answers[`${cur}_${p.number}`], here = !!there(cur, p.number);
        return `<li><span class="no">${p.number}</span><div><b>${esc(p.name)}</b><small>${done.length ? `${Math.round(n / done.length * 100)}% this season (${n} of ${done.length})` : "No sessions yet"}${said ? ` · Said ${said}` : ""}</small></div><button type="button" id="att-${cur}-${p.number}" class="${here ? "on-in" : ""}" data-came="${p.number}" data-event="${cur}" aria-pressed="${here}" aria-label="${esc(p.name)} was there"${off || !loaded.has("attendance") ? " disabled" : ""}>${here ? "There" : "Tick"}</button></li>`; })}`;
  },
  team() {
    const evs = upcoming().filter(e => e.kind === "match"), box = $("x-detail");
    if (locked.has("teams")) { $("x-pick").innerHTML = ""; box.innerHTML = `<p class="note">This tab opens once the new rules are published in Firebase.</p>`; return; }
    if (!evs.length) { $("x-pick").innerHTML = ""; box.textContent = "No fixtures coming up."; return; }
    const cur = evs.some(e => e.id === teamSel) ? teamSel : firstOn(evs), e = evs.find(x => x.id === cur), t = pickFor(cur), said = n => answers[`${cur}_${n}`];
    teamSel = cur;
    $("x-pick").innerHTML = pills(evs, cur, x => { const p = pickFor(x.id); return p.start.length ? `${p.start.length} of 11` : "Not picked"; });
    const rest = club.squad.filter(p => said(p.number) !== "in").length;
    const row = p => { const s = said(p.number), picked = t.start.includes(p.number) || t.subs.includes(p.number);
      return `<li><span class="no">${p.number}</span><div><b>${esc(p.name)}</b><small${picked && s === "out" ? ' class="off"' : ""}>${s ? `Said ${s}` : "No reply"}</small></div><div class="seg" role="group" aria-label="${esc(p.name)}">${[["start", "Start"], ["subs", "Sub"]].map(([k, l]) =>
        `<button type="button" class="${k === "subs" ? "sub" : k}" id="x-${p.number}-${k}" data-team="${k}" data-number="${p.number}" aria-pressed="${t[k].includes(p.number)}"${loaded.has("teams") ? "" : " disabled"}>${l}</button>`).join("")}</div></li>`; };
    const list = club.squad.filter(p => showAll || said(p.number) === "in" || t.start.includes(p.number) || t.subs.includes(p.number));
    box.innerHTML = `<h2 style="margin-top:0">${esc(e.title)}</h2><p style="margin:0">${label(e)} · ${esc(e.info)}</p>
      <div class="figs two"><div><b>${t.start.length}</b>of 11 starting</div><div><b>${t.subs.length}</b>subs</div></div>
      <div class="acts"><button type="button" class="red" data-do="graphic"${t.start.length === 11 ? "" : " disabled"}>Make line-up graphic</button>${rest ? `<button type="button" data-do="all">${showAll ? "Only show players who said In" : "Show everyone"}</button>` : ""}</div>
      ${list.length ? squadLists(row, list) : `<p>Nobody has said In yet. Tap Show everyone to pick from the whole squad.</p>`}`;
  },
  fees() {
    $("f-rules").hidden = !locked.has("charges"); $("f-body").hidden = locked.has("charges");
    if (locked.has("charges")) return;
    const debts = {}; let owed = 0, paid = 0;
    for (const c of charges) for (const [n, o] of Object.entries(c.owed)) { if (moved(n, o)) continue; const due = dueOn(c, o); if (o.paid) { paid += due; continue; } owed += due; const k = `${n}|${o.name}`, d = debts[k] ||= { name: o.name, total: 0, what: [] }; d.total += due; d.what.push(c.title); }
    const list = Object.values(debts).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
    $("f-top").innerHTML = !loaded.has("charges") ? "<p>Loading…</p>" : `<div class="figs two"><div><b>${money(owed)}</b>still to come</div><div><b>${money(paid)}</b>paid</div></div>
      <h2>Who owes</h2><ul class="list owes">${list.map(d => `<li><div><b>${esc(d.name)}</b><small>${esc(d.what.join(", "))}</small></div><strong>${money(d.total)}</strong></li>`).join("") || `<li class="empty">${charges.length ? "Everyone has paid" : "Nothing to collect yet"}</li>`}</ul>`;
    if (document.activeElement !== $("c-who")) { const was = $("c-who").value; $("c-who").innerHTML = payers().map(([v, t]) => `<option value="${v}">${esc(t)}</option>`).join(""); if ([...$("c-who").options].some(o => o.value === was)) $("c-who").value = was; }
    const c = charges.find(x => x.id === chargeSel) || charges[0]; chargeSel = c?.id;
    $("c-std").innerHTML = Object.entries(USUAL).filter(([k]) => standard[k]).map(([k, t]) => `<button type="button" id="std-use-${k}" data-do="usual" data-number="${k}">${t} ${money(standard[k])}</button>`).join("");
    for (const k in USUAL) if (!$("f-std").contains(document.activeElement)) $("std-" + k).value = standard[k] ? money(standard[k]).slice(1) : "";
    const live = x => Object.entries(x.owed).filter(([n, o]) => !moved(n, o)).map(e => e[1]);
    const count = x => { const o = live(x); return `${o.filter(y => y.paid).length} of ${o.length} paid`; };
    const price = x => { const all = Object.values(x.owed); return all.length === 1 ? `${esc(all[0].name)}, ${money(dueOn(x, all[0]))}` : all.some(o => dueOn(x, o) !== x.amount) ? `${money(live(x).reduce((n, o) => n + (o.paid ? 0 : dueOn(x, o)), 0))} still to come` : `${money(x.amount)} each`; };
    $("f-pick").innerHTML = charges.map(x => `<button type="button" id="fees-pick-${esc(x.id)}" data-charge="${esc(x.id)}" aria-pressed="${x === c}">${esc(x.title)}<span>${price(x)}</span><span>${count(x)}</span></button>`).join("");
    if (!c) { $("f-detail").innerHTML = ""; return; }
    if ($("f-detail").contains(document.activeElement) && document.activeElement.matches("input, select")) return;
    const people = Object.entries(c.owed).sort((a, b) => a[1].name.localeCompare(b[1].name)), others = payable().filter(p => !c.owed[p.key]);
    $("f-detail").innerHTML = `<h3 style="color:var(--ink);margin-top:0">${esc(c.title)}</h3><p style="margin:0 0 8px">${price(c)} · ${count(c)}</p><ul class="list people">${people.map(([n, o]) => moved(n, o) ? `<li><div><b>${esc(o.name)}</b><small>${money(dueOn(c, o))}, now part of ${esc(moved(n, o).title)}</small></div></li>` : `<li><div><b>${esc(o.name)}</b>${o.paid ? `<small>${money(dueOn(c, o))}</small>` : ""}</div><div class="acts">${o.paid ? "" : `<span class="pay">£<input id="amt-${n}" data-amount="${n}" inputmode="decimal" autocomplete="off" aria-label="${esc(o.name)} owes" value="${money(dueOn(c, o)).slice(1)}"></span>`}<button type="button" id="fee-${n}" class="${o.paid ? "on-in" : ""}" data-do="paid" data-number="${n}" aria-pressed="${o.paid}">${o.paid ? "Paid" : "Mark paid"}</button><button type="button" data-do="unowe" data-number="${n}">Remove</button></div></li>`).join("") || `<li class="empty">Nobody is on this one yet</li>`}</ul>
      ${others.length ? `<div class="adder"><label for="c-add">Add a player</label><select id="c-add"><option value="">Pick a player</option>${others.map(p => `<option value="${esc(p.key)}">${esc(p.name)}</option>`).join("")}</select></div>` : ""}
      <div class="acts" style="margin-top:20px"><button type="button" data-do="uncharge">Delete this payment</button></div>`;
  },
  people() {
    const who = n => { const p = club.squad.find(x => x.number === n); return p ? `#${n} ${p.name}` : n == null || n > STAFF ? "Not a player" : `#${n}`; };
    $("reqs").innerHTML = requests.map(r => { const taken = r.player != null && members.find(m => m.player === r.player);
      return `<li><div><b>${esc(r.name)}</b><small>${esc(r.email)} · ${esc(who(r.player))}</small>${taken ? `<small class="off">${esc(taken.email)} already signs in as this player</small>` : ""}</div><div class="acts">
      <button type="button" class="red" data-do="let" data-role="player" data-id="${esc(r.id)}">${r.player == null ? "Let in, same access as players" : "Let in"}</button>${owner ? `<button type="button" data-do="let" data-role="manager" data-id="${esc(r.id)}">Let in as manager</button>` : ""}<button type="button" data-do="refuse" data-id="${esc(r.id)}">Refuse</button></div></li>`; }).join("") || `<li class="empty">Nobody is waiting</li>`;
    $("mems").innerHTML = members.map(m => `<li><div><b>${esc(m.name)}</b><small>${esc(m.email)} · ${esc(who(m.player))}${m.role === "manager" ? " · Manager" : ""}</small></div><div class="acts">
      ${owner ? `<button type="button" data-do="role" data-id="${esc(m.id)}">${m.role === "manager" ? "Remove as manager" : "Make manager"}</button>` : ""}${owner || m.role === "player" ? `<button type="button" data-do="remove" data-id="${esc(m.id)}">Remove</button>` : ""}</div></li>`).join("") || `<li class="empty">Nobody yet</li>`;
  }
};
const PANELS = { mine: "My answers", avail: "Availability", team: "Team", att: "Attendance", fees: "Fees", people: "People" };
// A redraw between pressing and letting go would swallow the tap, so an update that arrives then waits.
let pressed = false, waiting = false;
const release = () => setTimeout(() => { pressed = false; if (waiting) render(); }, 60);
addEventListener("pointerdown", () => pressed = true, true);
addEventListener("click", () => pressed = false, true);
for (const t of ["pointerup", "pointercancel"]) addEventListener(t, release, true);
function render() {
  if (pressed) { waiting = true; return; }
  waiting = false;
  if ($("v-app").hidden) return;
  const tabs = [...(member?.player != null ? ["mine"] : []), ...(manager ? ["avail", "team", "att", "fees", "people"] : [])];
  if (!tabs.includes(tab)) tab = manager ? "avail" : tabs[0];
  $("tabs").hidden = tabs.length < 2;
  const focus = document.activeElement?.id, x = ["a-pick", "t-pick", "x-pick", "f-pick", "tabs"].map(i => [i, $(i).scrollLeft]);
  $("tabs").innerHTML = tabs.map(t => `<button type="button" id="tab-${t}" data-tab="${t}" aria-pressed="${t === tab}">${PANELS[t]}${t === "people" && requests.length ? ` (${requests.length})` : ""}</button>`).join("");
  for (const t in PANELS) $("p-" + t).hidden = t !== tab;
  if (tab) draw[tab]();
  for (const [i, l] of x) $(i).scrollLeft = l;
  if (focus && document.activeElement?.id !== focus) $(focus)?.focus({ preventScroll: true });
}

/* ---------- who is this, and what may they see ---------- */
const listen = (ref, put, name) => stops.push(fb.onSnapshot(ref, s => { put(s); render(); }, e => name && e.code === "permission-denied" ? (locked.add(name), render()) : say("The connection was lost. Reload the page to carry on.")));
const stopAll = () => { stops.forEach(f => f()); stops = []; loaded = new Set(); answers = {}; sessions = {}; came = {}; training = {}; members = []; requests = []; teams = {}; charges = []; standard = {}; locked = new Set(); };
const allowed = async p => { try { await p(); return true; } catch (e) { if (e.code === "permission-denied") return false; throw e; } };
let opened = "";
function openApp() {
  const key = `${manager}|${owner}|${member?.player}`;
  if (opened === key) return render();
  opened = key; stopAll(); watchMember();
  show("app");
  const col = n => fb.collection(db, n);
  listen(manager ? col("answers") : fb.query(col("answers"), fb.where("player", "==", member.player)), s => { answers = {}; s.forEach(d => answers[d.id] = d.data().answer); loaded.add("answers"); });
  listen(col("sessions"), s => { sessions = {}; s.forEach(d => { if (d.data().off) sessions[d.id] = true; }); loaded.add("sessions"); });
  listen(at("settings/training"), s => { training = s.data() || {}; if (!$("f-train").contains(document.activeElement)) { $("s-time").value = training.time || ""; $("s-place").value = training.place || ""; } });
  if (manager) {
    const list = s => s.docs.map(d => ({ ...d.data(), id: d.id })).sort((a, b) => a.name.localeCompare(b.name));
    listen(col("attendance"), s => { came = {}; s.forEach(d => came[d.id] = true); loaded.add("attendance"); });
    listen(at("public/attendance"), s => { if (!loaded.has("board")) shareBest(); board = s.data(); loaded.add("board"); });
    listen(col("teams"), s => { teams = {}; s.forEach(d => teams[d.id] = d.data()); loaded.add("teams"); }, "teams");
    listen(col("charges"), s => { const all = s.docs.map(d => ({ ...d.data(), id: d.id })); standard = all.find(c => c.id === "standard")?.owed || {}; charges = all.filter(c => c.id !== "standard").sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title)); loaded.add("charges"); }, "charges");
    listen(col("members"), s => { members = list(s); });
    listen(col("requests"), s => { requests = list(s); });
  }
  render();
}
let memberKey = "";
function watchMember() {
  stops.push(fb.onSnapshot(at("members/" + user.uid), s => {
    const now = JSON.stringify(s.data() || null);
    if (now !== memberKey) { memberKey = now; decide(); }
  }, () => {}));
}
async function decide() {
  const me = user;
  try {
    const m = await fb.getDoc(at("members/" + me.uid));
    const own = await allowed(() => fb.getDoc(at("owner/check")));
    const ask = await fb.getDoc(at("requests/" + me.uid));
    if (me !== user) return;
    member = m.data() || null; memberKey = JSON.stringify(member); owner = own; manager = own || member?.role === "manager"; asked = ask.data() || null;
    if (manager || member?.player != null) return openApp();
    opened = ""; stopAll(); watchMember();
    if (member) { show("wait"); $("w-name").textContent = member.name; return; }
    if (asked && !changing) { $("w-name").textContent = asked.name; return show("wait"); }
    say(""); show("request");
  } catch (e) { console.error(e); if (me === user) notice(e.code === "permission-denied" ? "Something went wrong signing you in. Tap Sign out, then sign in again." : "The portal can't be reached. Check your connection and reload."); }
}
async function onUser(u) {
  user = u; say(""); opened = ""; memberKey = ""; changing = false; stopAll(); member = asked = null; manager = owner = false; tab = ""; sel = attSel = null;
  if (!u) return show("login");
  if (!u.emailVerified) { $("ver-email").textContent = u.email; return show("verify"); }
  notice("Signing you in…"); $("signout").hidden = false;
  // Straight after someone confirms their email, this browser still holds a pass from before; the rules need a new one.
  try { if (!(await u.getIdTokenResult()).claims.email_verified) await u.getIdToken(true); } catch { return notice("The portal can't be reached. Check your connection and reload."); }
  if (u === user) await decide();
}
const recheck = async () => { await user.reload(); if (!auth.currentUser?.emailVerified) return false; await auth.currentUser.getIdToken(true); await onUser(auth.currentUser); return true; };
document.addEventListener("visibilitychange", () => { if (!document.hidden && user && !$("v-verify").hidden) recheck().catch(() => {}); });

/* ---------- buttons ---------- */
const WHY = {
  "auth/invalid-credential": "That email and password don't match. Try again, or tap Forgot password.",
  "auth/wrong-password": "That email and password don't match. Try again, or tap Forgot password.",
  "auth/user-not-found": "That email and password don't match. Try again, or tap Forgot password.",
  "auth/email-already-in-use": "That email already has a login. Sign in instead, or tap Forgot password.",
  "auth/weak-password": "Pick a longer password, at least 8 characters.",
  "auth/too-many-requests": "Too many tries. Wait a few minutes and try again.",
  "auth/popup-blocked": "Google sign-in was blocked. Use your email instead.",
  "auth/operation-not-supported-in-this-environment": "Google sign-in doesn't work here. Use your email instead.",
  "auth/network-request-failed": "No connection. Check your signal and try again."
};
const attempt = async (btn, job) => { say(""); btn.disabled = true; try { await job(); } catch (e) { if (!/popup-closed|cancelled-popup/.test(e.code)) say(WHY[e.code] || "That didn't work. Try again in a moment."); } finally { btn.disabled = false; } };
let creating = false;
function mode(c) {
  creating = c; $("go").textContent = c ? "Create login" : "Sign in"; $("mode").textContent = c ? "Already have a login? Sign in" : "New here? Create a login";
  $("password").autocomplete = c ? "new-password" : "current-password"; $("forgot").hidden = c; say("");
}
$("mode").onclick = () => mode(!creating);
$("google").onclick = ev => attempt(ev.currentTarget, () => fb.signInWithPopup(auth, new fb.GoogleAuthProvider()));
$("f-login").onsubmit = ev => { ev.preventDefault(); const e = $("email").value.trim(), p = $("password").value;
  attempt($("go"), async () => {
    if (creating) await fb.sendEmailVerification((await fb.createUserWithEmailAndPassword(auth, e, p)).user, { url: location.origin + location.pathname });
    else await fb.signInWithEmailAndPassword(auth, e, p);
    $("password").value = "";
  }); };
$("forgot").onclick = ev => { const e = $("email").value.trim(); if (!e) return say("Type your email first, then tap Forgot password.");
  attempt(ev.currentTarget, async () => { await fb.sendPasswordResetEmail(auth, e); say("If that email has a login, a link to set a new password is on its way. Check your spam folder too."); }); };
$("ver-done").onclick = ev => attempt(ev.currentTarget, async () => { if (!await recheck()) say("Not confirmed yet. Tap the link in the email first."); });
$("ver-again").onclick = ev => attempt(ev.currentTarget, async () => { await fb.sendEmailVerification(user, { url: location.origin + location.pathname }); say("Sent. It can take a minute."); });
$("signout").onclick = () => fb.signOut(auth);
$("w-change").onclick = () => { changing = true; show("request"); };
$("r-player").onchange = () => { $("r-other").hidden = $("r-player").value !== "other"; $("r-name").required = !$("r-other").hidden; };
$("f-request").onsubmit = async ev => { ev.preventDefault();
  const v = $("r-player").value, p = club.squad.find(x => String(x.number) === v), name = p ? p.name : $("r-name").value.trim(); if (!name) return;
  if (await save("requests", () => fb.setDoc(at("requests/" + user.uid), { name, email: user.email, player: p ? p.number : null, at: fb.serverTimestamp() }))) { changing = false; decide(); } };
$("f-train").onsubmit = async ev => { ev.preventDefault(); if (await save("settings", () => fb.setDoc(at("settings/training"), { time: $("s-time").value.trim(), place: $("s-place").value.trim() }))) say("Saved."); };

const summary = id => {
  const e = upcoming().find(x => x.id === id), names = k => club.squad.filter(p => (answers[`${id}_${p.number}`] || "") === k).map(p => p.name);
  const title = `${e.kind === "match" ? "Match v " : ""}${e.title}, ${label(e)}`; if (sessions[id]) return `${title}: CALLED OFF`;
  const part = (t, l) => l.length ? `\n\n${t} (${l.length}): ${l.join(", ")}` : "";
  return `${title}\n${e.info}${part("In", names("in"))}${part("Out", names("out"))}${part("Still to reply", names(""))}\n\nNot replied? ${location.origin}${location.pathname}`;
};
let sure = null;   // Remove and Refuse ask for a second tap
$("v-app").addEventListener("click", async ev => {
  const b = ev.target.closest("button"); if (!b) return;
  const { tab: t, pick, answer, event, player, came: n, do: act, id, team, number, charge } = b.dataset;
  if (t) { tab = t; say(""); return render(); }
  if (pick) { if (tab === "avail") sel = pick; else if (tab === "team") { teamSel = pick; $("x-graphic").innerHTML = ""; } else attSel = pick; say(""); return render(); }
  if (charge) { chargeSel = charge; say(""); return render(); }
  if (team) return choose(team, +number);
  if (answer) return mark(event, +player, answer);
  if (n) return setOrClear(`attendance/${event}_${n}`, came[`${event}_${n}`] ? null : { event, player: +n }).then(shareBest);
  if (act === "off") { if (tab === "avail") sel = event; else attSel = event; return setOrClear("sessions/" + event, sessions[event] ? null : { off: true }).then(shareBest); }
  if (act === "copy") { const text = summary(event); try { await navigator.clipboard.writeText(text); b.textContent = "Copied"; } catch { say(text); } return; }
  if (["remove", "refuse", "uncharge", "unowe"].includes(act) && sure !== b) { sure = b; b.textContent = "Tap again to confirm"; return; }
  sure = null;
  if (act === "all") { showAll = !showAll; return render(); }
  if (act === "graphic") { const t = pickFor(teamSel), e = upcoming().find(x => x.id === teamSel), who = ns => club.squad.filter(p => ns.includes(p.number)).sort((a, b) => POS.indexOf(a.position) - POS.indexOf(b.position) || a.number - b.number);
    return lineupGraphic($("x-graphic"), { title: e.title, when: label(e), info: `${e.home ? "Home" : "Away"} · Kick-off ${e.ko}`, date: e.date, start: who(t.start), subs: who(t.subs) }); }
  if (act === "usual") { const month = number === "monthly";
    $("c-title").value = month ? `${today().toLocaleDateString("en-GB", { month: "long" })} fees` : USUAL[number]; $("c-amount").value = money(standard[number]).slice(1); $("c-who").value = month ? "all" : ""; if (!month) $("c-who").focus(); return; }
  if (act === "unlist") { $("f-check").hidden = true; return; }
  if ($("f-detail").contains(document.activeElement)) document.activeElement.blur();   // so the list redraws after this tap
  const c = charges.find(x => x.id === chargeSel);
  if (act === "paid" && c) return direct(() => fb.updateDoc(at("charges/" + c.id), { [`owed.${number}.paid`]: !c.owed[number].paid }));
  if (act === "unowe" && c) return direct(() => fb.updateDoc(at("charges/" + c.id), { [`owed.${number}`]: fb.deleteField() }));
  if (act === "uncharge" && c) return direct(() => fb.deleteDoc(at("charges/" + c.id)));
  const m = members.find(x => x.id === id), r = requests.find(x => x.id === id);
  if (act === "let" && r) return save("people", () => { const w = fb.writeBatch(db); w.set(at("members/" + id), { name: r.name, email: r.email, player: r.player ?? (b.dataset.role === "player" ? staffNumber() : null), role: b.dataset.role }); w.delete(at("requests/" + id)); return w.commit(); });
  if (act === "refuse") return setOrClear("requests/" + id, null);
  if (act === "remove") return setOrClear("members/" + id, null);
  if (act === "role" && m) return setOrClear("members/" + id, { name: m.name, email: m.email, player: m.player ?? staffNumber(), role: m.role === "manager" ? "player" : "manager" });
});

$("p-fees").addEventListener("change", ev => { const el = ev.target, n = el.dataset.amount;
  if (n) { const amount = pence(el.value); el.blur(); if (!amount) { render(); return say("Type the amount in pounds, like 5 or 7.50."); }
    return direct(() => fb.updateDoc(at("charges/" + chargeSel), { [`owed.${n}.amount`]: amount })); }
  if (el.id !== "c-add" || !el.value) return;
  const p = payable().find(x => x.key === el.value); el.blur(); direct(() => fb.updateDoc(at("charges/" + chargeSel), { [`owed.${p.key}`]: { name: p.name, paid: false } })); });
$("f-std").onsubmit = ev => { ev.preventDefault(); const amounts = {};
  for (const k in USUAL) { const raw = $("std-" + k).value.trim(); if (!raw) continue; const n = pence(raw); if (!n) return say("Type the amount in pounds, like 5 or 7.50."); amounts[k] = n; }
  document.activeElement.blur(); direct(() => fb.setDoc(at("charges/standard"), usualDoc(amounts))); $("f-std-box").open = false; };

/* ---------- a pasted fees list ---------- */
let pasted = null;
$("f-list").onsubmit = ev => { ev.preventDefault();
  pasted = readList($("l-text").value); say("");
  if (!pasted.rows.length) { $("f-check").hidden = true; return say("I couldn't find any names in that. Put one person on each line."); }
  const usual = { ...standard, ...pasted.standard }, people = payable(), names = [...people].sort((a, b) => a.name.localeCompare(b.name));
  $("f-check").innerHTML = `<h2>Check it before saving</h2><label for="k-title">What for</label><input id="k-title" maxlength="60" required value="${esc(pasted.title)}" style="max-width:440px"><p id="k-same"></p>
    <ul class="list">${pasted.rows.map((r, i) => { const m = matchName(r.name, people), amount = r.amount ?? usual.monthly;
      return `<li data-row="${i}"><div><b>${esc(r.name)}</b><small>${r.paid ? "Ticked as paid" : r.amount ? `Owes ${money(r.amount)} in total` : `<span class="fix">No tick or amount, so ${amount ? `set to the ${money(amount)} monthly fee` : "type what they owe"}</span>`}</small><small class="fix" data-note></small></div>
        <select id="k-who-${i}" aria-label="Who is ${esc(r.name)}">${names.map(p => `<option value="${esc(p.key)}"${p === m ? " selected" : ""}>${esc(p.name)}</option>`).join("")}<option value="new"${m ? "" : " selected"}>${esc(r.name)} (not in the squad)</option><option value="">Leave out</option></select>
        <div class="opts"><span class="pay">£<input id="k-amount-${i}" inputmode="decimal" autocomplete="off" aria-label="Amount for ${esc(r.name)}" value="${amount ? money(amount).slice(1) : ""}"></span><label class="tick"><input type="checkbox" id="k-paid-${i}"${r.paid ? " checked" : ""}>Paid</label></div></li>`; }).join("")}</ul>
    ${Object.keys(pasted.standard).length ? `<p>Also saves your usual amounts: ${Object.entries(pasted.standard).map(([k, n]) => `${USUAL[k].toLowerCase()} ${money(n)}`).join(", ")}.</p>` : ""}
    ${pasted.unused.length ? `<p>Not used: ${pasted.unused.map(esc).join(" / ")}</p>` : ""}
    <p id="k-sum"></p><div class="acts"><button type="submit" class="red">Save this list</button><button type="button" data-do="unlist">Cancel</button></div>`;
  $("f-check").hidden = false; checkList(); $("f-check").scrollIntoView({ block: "start" }); };
// What the list on screen would save, with a problem in words if it can't be saved yet.
function checkList() {
  const title = $("k-title").value.trim(), same = charges.find(c => c.title.toLowerCase() === title.toLowerCase()), owed = {}, whole = []; let problem = "", due = 0, paid = 0;
  pasted.rows.forEach((r, i) => { const v = $("k-who-" + i).value, note = document.querySelector(`#f-check [data-row="${i}"] [data-note]`); note.textContent = ""; if (!v) return;
    const key = v === "new" ? guestKey(r.name) : v, name = v === "new" ? r.name : payable().find(p => p.key === v)?.name || r.name, amount = pence($("k-amount-" + i).value), done = $("k-paid-" + i).checked;
    if (owed[key]) { note.textContent = `${name} is on this list twice`; problem ||= `${name} is on the list twice. Change or leave out one of them.`; return; }
    if (!amount) problem ||= `Type an amount for ${r.name}, like 5 or 7.50.`;
    owed[key] = { name, paid: done, amount }; if (done) paid++; else due += amount || 0;
    const before = unpaid(key, same?.id), sum = before.reduce((n, c) => n + dueOn(c, c.owed[key]), 0); if (!before.length) return;
    if (!done && r.amount) { whole.push(key); note.textContent = `Takes the place of ${money(sum)} unpaid on ${before.map(c => c.title).join(", ")}`; }
    else note.textContent = `Also has ${money(sum)} unpaid on ${before.map(c => c.title).join(", ")}, which stays`; });
  $("k-same").textContent = same ? `This replaces the ${same.title} you already have, including anything marked paid on it since.` : "";
  $("k-sum").textContent = `${Object.keys(owed).length} people: ${paid} paid, ${money(due)} still to come.`;
  if (!Object.keys(owed).length) problem = "Everyone is left out, so there's nothing to save.";
  return { title, same, owed, whole, problem };
}
$("f-check").addEventListener("input", checkList);
$("f-check").onsubmit = ev => { ev.preventDefault();
  const { title, same, owed, whole, problem } = checkList(); if (problem) { $("k-sum").textContent = problem; return; } if (!title) return;
  const ref = same ? at("charges/" + same.id) : fb.doc(fb.collection(db, "charges")), usual = { ...standard, ...pasted.standard }, w = fb.writeBatch(db);
  w.set(ref, { title, amount: usual.monthly || Object.values(owed)[0].amount, date: same?.date || iso(today()), owed });
  for (const c of charges) { const old = whole.filter(k => unpaid(k, ref.id).includes(c)); if (old.length) w.update(at("charges/" + c.id), Object.fromEntries(old.map(k => [`owed.${k}.moved`, ref.id]))); }
  if (Object.keys(pasted.standard).length) w.set(at("charges/standard"), usualDoc(usual));
  const b = ev.submitter; if (b) b.disabled = true;
  w.commit().then(() => { chargeSel = ref.id; $("f-check").hidden = true; $("l-text").value = ""; render(); say(`${title} saved.`); $("f-top").scrollIntoView({ block: "start" }); }, () => { if (b) b.disabled = false; say("That didn't save. Check your connection and try again."); }); };
$("f-charge").onsubmit = ev => { ev.preventDefault();
  const title = $("c-title").value.trim(), amount = pence($("c-amount").value);
  if (!title) return; if (!amount) return say("Type the amount in pounds, like 5 or 7.50.");
  const ref = fb.doc(fb.collection(db, "charges")); chargeSel = ref.id;
  direct(() => fb.setDoc(ref, { title, amount, date: iso(today()), owed: Object.fromEntries(payersOf($("c-who").value).map(p => [p.number, { name: p.name, paid: false }])) }));
  $("c-title").value = ""; };

/* ---------- start ---------- */
if (!config) notice("The player portal is being set up. Check back soon.");
else try {
  club = await (await fetch("club-data.json", { cache: "no-cache" })).json();
  $("r-player").innerHTML = `<option value="">Pick your name</option>` + [...club.squad].sort((a, b) => a.name.localeCompare(b.name)).map(p => `<option value="${p.number}">${esc(p.name)} (#${p.number})</option>`).join("") + `<option value="other">I'm not on this list</option>`;
  ({ auth, db } = fb.connect(config));
  let last;
  fb.onIdTokenChanged(auth, u => { const k = u ? u.uid + u.emailVerified : ""; if (k !== last) { last = k; onUser(u); } });
} catch { notice("The portal can't be reached. Check your connection and reload."); }
