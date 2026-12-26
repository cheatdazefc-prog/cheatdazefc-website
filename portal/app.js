import { config } from "./config.js";
import * as fb from "./firebase.js";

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
let answers = {}, sessions = {}, came = {}, training = {}, members = [], requests = [];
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
    if (k > new Date()) out.push({ id: "m-" + f.date, date: f.date, kind: "match", title: f.opponent, info: `${f.home ? "Home" : "Away"} · Kick-off ${f.ko} · ${f.venue}` });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}
function pastTraining() {
  const d = today(), out = [];
  d.setDate(d.getDate() - (d.getDay() - TRAINING_DAY + 7) % 7);
  for (const start = new Date(parseInt(club.season), 7, 1); d >= start; d.setDate(d.getDate() - 7)) out.push({ id: "t-" + iso(d), date: iso(d) });
  return out;
}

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

/* ---------- drawing ---------- */
const seg = (e, p, name) => `<div class="seg" role="group" aria-label="${esc(name)}">${[["in", "In"], ["out", "Out"]].map(([k, t]) =>
  `<button type="button" class="${k}" id="${tab}-${e.id}-${p}-${k}" data-event="${e.id}" data-player="${p}" data-answer="${k}" aria-pressed="${answers[`${e.id}_${p}`] === k}"${sessions[e.id] || !loaded.has("answers") ? " disabled" : ""}>${t}</button>`).join("")}</div>`;
const squadLists = row => `<div class="squad">${POS.map(q => [q, club.squad.filter(p => p.position === q)]).filter(x => x[1].length).map(([q, l]) => `<div><h3>${q}s</h3><ul class="list">${l.map(row).join("")}</ul></div>`).join("")}</div>`;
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
    const got = (id, k) => club.squad.filter(p => answers[`${id}_${p.number}`] === k), yes = got(cur, "in"), no = got(cur, "out");
    $("a-pick").innerHTML = pills(evs, cur, x => got(x.id, "in").length + " in");
    $("a-detail").innerHTML = `<h2 style="margin-top:0">${esc(e.title)}</h2><p style="margin:0">${label(e)} · ${esc(e.info)}</p>${off ? `<p class="off">Called off</p>` : ""}
      <div class="figs"><div><b>${yes.length}</b>in</div><div><b>${no.length}</b>out</div><div><b>${club.squad.length - yes.length - no.length}</b>no reply</div></div>
      <div class="pos">${POS.map(q => `<span>${q}s in: <strong>${yes.filter(p => p.position === q).length}</strong></span>`).join("")}</div>
      <div class="acts"><button type="button" data-do="copy" data-event="${cur}">Copy summary for the group chat</button><button type="button" data-do="off" data-event="${cur}">${off ? "Put it back on" : "Call it off"}</button></div>
      ${squadLists(p => `<li><span class="no">${p.number}</span><div><b>${esc(p.name)}</b></div>${seg(e, p.number, p.name)}</li>`)}`;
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
  people() {
    const who = n => { const p = club.squad.find(x => x.number === n); return p ? `#${n} ${p.name}` : n == null ? "Not a player" : `#${n}`; };
    $("reqs").innerHTML = requests.map(r => { const taken = r.player != null && members.find(m => m.player === r.player);
      return `<li><div><b>${esc(r.name)}</b><small>${esc(r.email)} · ${esc(who(r.player))}</small>${taken ? `<small class="off">${esc(taken.email)} already signs in as this player</small>` : ""}</div><div class="acts">
      ${r.player != null ? `<button type="button" class="red" data-do="let" data-role="player" data-id="${esc(r.id)}">Let in</button>` : ""}${owner ? `<button type="button" data-do="let" data-role="manager" data-id="${esc(r.id)}">Let in as manager</button>` : ""}<button type="button" data-do="refuse" data-id="${esc(r.id)}">Refuse</button></div></li>`; }).join("") || `<li class="empty">Nobody is waiting</li>`;
    $("mems").innerHTML = members.map(m => `<li><div><b>${esc(m.name)}</b><small>${esc(m.email)} · ${esc(who(m.player))}${m.role === "manager" ? " · Manager" : ""}</small></div><div class="acts">
      ${owner ? `<button type="button" data-do="role" data-id="${esc(m.id)}">${m.role === "manager" ? "Remove as manager" : "Make manager"}</button>` : ""}${owner || m.role === "player" ? `<button type="button" data-do="remove" data-id="${esc(m.id)}">Remove</button>` : ""}</div></li>`).join("") || `<li class="empty">Nobody yet</li>`;
  }
};
const PANELS = { mine: "My answers", avail: "Availability", att: "Attendance", people: "People" };
function render() {
  if ($("v-app").hidden) return;
  const tabs = [...(member?.player != null ? ["mine"] : []), ...(manager ? ["avail", "att", "people"] : [])];
  if (!tabs.includes(tab)) tab = manager ? "avail" : tabs[0];
  $("tabs").hidden = tabs.length < 2;
  const focus = document.activeElement?.id, x = ["a-pick", "t-pick", "tabs"].map(i => [i, $(i).scrollLeft]);
  $("tabs").innerHTML = tabs.map(t => `<button type="button" id="tab-${t}" data-tab="${t}" aria-pressed="${t === tab}">${PANELS[t]}${t === "people" && requests.length ? ` (${requests.length})` : ""}</button>`).join("");
  for (const t in PANELS) $("p-" + t).hidden = t !== tab;
  if (tab) draw[tab]();
  for (const [i, l] of x) $(i).scrollLeft = l;
  if (focus && document.activeElement?.id !== focus) $(focus)?.focus({ preventScroll: true });
}

/* ---------- who is this, and what may they see ---------- */
const listen = (ref, put) => stops.push(fb.onSnapshot(ref, s => { put(s); render(); }, () => say("The connection was lost. Reload the page to carry on.")));
const stopAll = () => { stops.forEach(f => f()); stops = []; loaded = new Set(); answers = {}; sessions = {}; came = {}; training = {}; members = []; requests = []; };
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
  const { tab: t, pick, answer, event, player, came: n, do: act, id } = b.dataset;
  if (t) { tab = t; say(""); return render(); }
  if (pick) { if (tab === "avail") sel = pick; else attSel = pick; say(""); return render(); }
  if (answer) return mark(event, +player, answer);
  if (n) return setOrClear(`attendance/${event}_${n}`, came[`${event}_${n}`] ? null : { event, player: +n }).then(shareBest);
  if (act === "off") { if (tab === "avail") sel = event; else attSel = event; return setOrClear("sessions/" + event, sessions[event] ? null : { off: true }).then(shareBest); }
  if (act === "copy") { const text = summary(event); try { await navigator.clipboard.writeText(text); b.textContent = "Copied"; } catch { say(text); } return; }
  if ((act === "remove" || act === "refuse") && sure !== b) { sure = b; b.textContent = "Tap again to confirm"; return; }
  sure = null;
  const m = members.find(x => x.id === id), r = requests.find(x => x.id === id);
  if (act === "let" && r) return save("people", () => { const w = fb.writeBatch(db); w.set(at("members/" + id), { name: r.name, email: r.email, player: r.player, role: b.dataset.role }); w.delete(at("requests/" + id)); return w.commit(); });
  if (act === "refuse") return setOrClear("requests/" + id, null);
  if (act === "remove") return setOrClear("members/" + id, null);
  if (act === "role" && m) return setOrClear("members/" + id, { name: m.name, email: m.email, player: m.player, role: m.role === "manager" ? "player" : "manager" });
});

/* ---------- start ---------- */
if (!config) notice("The player portal is being set up. Check back soon.");
else try {
  club = await (await fetch("club-data.json", { cache: "no-cache" })).json();
  $("r-player").innerHTML = `<option value="">Pick your name</option>` + [...club.squad].sort((a, b) => a.name.localeCompare(b.name)).map(p => `<option value="${p.number}">${esc(p.name)} (#${p.number})</option>`).join("") + `<option value="other">I'm not on this list</option>`;
  ({ auth, db } = fb.connect(config));
  let last;
  fb.onIdTokenChanged(auth, u => { const k = u ? u.uid + u.emailVerified : ""; if (k !== last) { last = k; onUser(u); } });
} catch { notice("The portal can't be reached. Check your connection and reload."); }
