// Draws the starting line-up picture (1080 x 1350, the Instagram portrait size) in the same look as the website's match graphics.
export async function lineupGraphic(out, { title, when, info, date, start, subs }) {
  out.textContent = "Making the graphic…";
  const W = 1080, H = 1350, HF = '"Big Shoulders Display","Arial Narrow",Impact,sans-serif', BF = '"Saira",system-ui,sans-serif';
  const crest = new Image(), loaded = new Promise(r => crest.onload = crest.onerror = r); crest.src = "../crest.png";
  const slow = new Promise(r => setTimeout(r, 5000));   // on a poor signal, draw with what has arrived
  await Promise.race([slow, Promise.allSettled([loaded, document.fonts.load(`900 60px ${HF}`), document.fonts.load(`600 30px ${BF}`)])]);
  const c = document.createElement("canvas"); c.width = W; c.height = H; const x = c.getContext("2d");
  x.fillStyle = "#040203"; x.fillRect(0, 0, W, H);
  const glow = (cx, cy, r, a) => { const g = x.createRadialGradient(cx, cy, 0, cx, cy, r); g.addColorStop(0, `rgba(180,0,1,${a})`); g.addColorStop(1, "rgba(180,0,1,0)"); x.fillStyle = g; x.fillRect(0, 0, W, H); };
  glow(W, 0, 950, .8); glow(0, H, 850, .55);
  const fit = (t, weight, size, face, max) => { do x.font = `${weight} ${size}px ${face}`; while (x.measureText(t).width > max && (size -= 2) > 18); };
  if (crest.naturalWidth) x.drawImage(crest, W - 80 - 170, 60, 170, 170);
  x.textAlign = "left"; x.fillStyle = "#FBF9F9"; fit("STARTING XI", 900, 130, HF, 730); x.fillText("STARTING XI", 80, 175);
  const v = `V ${title.toUpperCase()}`; x.fillStyle = "#ff3b3c"; fit(v, 900, 58, HF, 730); x.fillText(v, 80, 245);
  const sub = `${when} · ${info}`.toUpperCase(); x.fillStyle = "#FBF9F9"; fit(sub, 600, 28, BF, 920); x.fillText(sub, 80, 295);
  start.forEach((p, i) => { const y = 385 + i * 66; x.fillStyle = "#ff3b3c"; x.font = `900 60px ${HF}`; x.textAlign = "right"; x.fillText(p.number, 150, y);
    x.textAlign = "left"; x.fillStyle = "#FBF9F9"; fit(p.name.toUpperCase(), 800, 60, HF, 820); x.fillText(p.name.toUpperCase(), 180, y); });
  if (subs.length) {
    const text = subs.map(p => `${p.number} ${p.name}`); let size = 30, lines;
    do { x.font = `600 ${size}px ${BF}`; lines = [""]; for (const t of text) { const l = lines[lines.length - 1], n = l ? `${l}  ·  ${t}` : t; if (x.measureText(n).width > 920 && l) lines.push(t); else lines[lines.length - 1] = n; } } while (lines.length * size * 1.3 > 118 && (size -= 2) > 14);
    x.fillStyle = "#ff3b3c"; x.font = `800 36px ${HF}`; x.fillText("SUBS", 80, 1110); x.fillStyle = "#FBF9F9"; x.font = `600 ${size}px ${BF}`; lines.forEach((l, i) => x.fillText(l, 80, 1150 + i * size * 1.3));
  }
  x.fillStyle = "#B40001"; x.fillRect(0, H - 90, W, 90); x.fillStyle = "#FBF9F9"; x.textAlign = "center"; x.font = `900 52px ${HF}`; x.fillText("CHEAT DAZE FC", W / 2, H - 28);
  // Not toBlob: a browser can put that off until the page is idle.
  const url = c.toDataURL("image/png"), bytes = Uint8Array.from(atob(url.split(",")[1]), ch => ch.charCodeAt(0));
  const name = `cheat-daze-lineup-${date}.png`, file = new File([bytes], name, { type: "image/png" });
  const img = new Image(); img.src = url; img.alt = `Starting line-up v ${title}: ${start.map(p => p.name).join(", ")}`;
  const acts = document.createElement("div"); acts.className = "acts";
  if (navigator.canShare?.({ files: [file] })) { const b = document.createElement("button"); b.type = "button"; b.className = "red"; b.textContent = "Share or save"; b.onclick = () => navigator.share({ files: [file] }).catch(() => {}); acts.append(b); }
  const a = document.createElement("a"); a.className = "btn"; a.href = url; a.download = name; a.textContent = "Download"; acts.append(a);
  out.replaceChildren(img, acts); img.scrollIntoView({ block: "nearest" });
}
