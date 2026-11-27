// Share: renders a 1200x630 postcard (scene snapshot + copy) and opens a share
// panel: copy image, post on X / WhatsApp (text + link; paste the image),
// copy text, download, and the system share sheet where the browser has one.
// Server-rendered OG cards for link previews are a separate endpoint
// (/og in both backends) — see docs/ARCHITECTURE.md.
import { COPY, fmt } from "./config.js";

const W = 1200, H = 630;

async function renderCard({ snapshot, stillMs, others, pct }) {
  await Promise.all([
    document.fonts.load('italic 400 84px "Playfair Display"'),
    document.fonts.load('italic 400 34px "Playfair Display"'),
  ]).catch(() => {});
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d");
  g.fillStyle = "#0b1020"; g.fillRect(0, 0, W, H);
  if (snapshot) {
    // cover-crop the room into the card, no stretching
    const sw = snapshot.width, sh = snapshot.height;
    const k = Math.max(W / sw, H / sh);
    const cw = W / k, ch = H / k;
    g.drawImage(snapshot, (sw - cw) / 2, (sh - ch) / 2, cw, ch, 0, 0, W, H);
  }
  const grad = g.createLinearGradient(0, H * 0.3, 0, H);
  grad.addColorStop(0, "rgba(6,8,18,0)");
  grad.addColorStop(1, "rgba(6,8,18,0.9)");
  g.fillStyle = grad; g.fillRect(0, 0, W, H);

  const serif = '"Playfair Display", Georgia, serif';
  const mono = 'ui-monospace, "SF Mono", Menlo, monospace';
  g.textAlign = "left";
  g.shadowColor = "rgba(255,179,92,0.35)"; g.shadowBlur = 40;
  g.fillStyle = "#ffd9a0";
  g.font = `400 110px ${serif}`;
  g.fillText(fmt(stillMs), 70, H - 196);
  g.shadowBlur = 0;

  g.fillStyle = "#e8e4da";
  g.font = `italic 400 36px ${serif}`;
  g.fillText(others > 0 ? `still, with ${others.toLocaleString()} ${others === 1 ? "stranger" : "strangers"}` : "still, the first light in the room", 74, H - 138);

  g.fillStyle = "#8a94b0";
  g.font = `22px ${mono}`;
  const spaced = (t) => t;
  g.letterSpacing = "3px";
  if (pct != null) g.fillText(spaced(COPY.cardPct(pct)), 74, H - 88);
  g.fillText(spaced(COPY.siteUrl().replace(/^https?:\/\//, "")), 74, pct != null ? H - 54 : H - 88);

  // a small lamp-coloured mark, top-right
  g.letterSpacing = "5px"; g.font = `15px ${mono}`; g.textAlign = "right"; g.fillStyle = "rgba(232,228,218,.6)";
  g.fillText(spaced("the quiet room"), W - 56, 62);

  const blob = await new Promise((r) => c.toBlob(r, "image/png"));
  return { blob, url: URL.createObjectURL(blob) };
}

function toast(panel, msg) {
  const t = panel.querySelector("#shareToast");
  t.textContent = msg; t.classList.add("on");
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove("on"), 2200);
}

export async function openShare({ snapshot, stillMs, others, pct }) {
  const panel = document.getElementById("share");
  const { blob, url } = await renderCard({ snapshot, stillMs, others, pct });
  const file = new File([blob], "the-quiet-room.png", { type: "image/png" });
  const text = COPY.shareText(stillMs, others, pct);
  const link = COPY.siteUrl();

  panel.querySelector("#shareImg").src = url;
  const native = navigator.canShare && navigator.canShare({ files: [file] });
  panel.querySelector("#shareNative").hidden = !native;
  panel.hidden = false;

  const on = (id, fn) => { panel.querySelector(id).onclick = fn; };
  on("#shareCopyImg", async () => {
    try { await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]); toast(panel, "image copied · paste it into your post"); }
    catch { toast(panel, "couldn't copy the image here · use download"); }
  });
  on("#shareX", () => {
    navigator.clipboard?.write?.([new ClipboardItem({ "image/png": blob })]).catch(() => {});
    open(`https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(link)}`, "_blank", "noopener");
    toast(panel, "image copied too · paste it into the post");
  });
  on("#shareWa", () => {
    navigator.clipboard?.write?.([new ClipboardItem({ "image/png": blob })]).catch(() => {});
    open(`https://wa.me/?text=${encodeURIComponent(`${text} ${link}`)}`, "_blank", "noopener");
  });
  on("#shareCopyText", async () => {
    try { await navigator.clipboard.writeText(`${text} ${link}`); toast(panel, "text copied"); }
    catch { toast(panel, "couldn't copy here"); }
  });
  on("#shareDownload", () => {
    const a = document.createElement("a"); a.href = url; a.download = "the-quiet-room.png"; a.click();
  });
  on("#shareNative", async () => { try { await navigator.share({ files: [file], text: `${text} ${link}` }); } catch {} });
  const close = () => { panel.hidden = true; setTimeout(() => URL.revokeObjectURL(url), 1000); removeEventListener("keydown", esc); };
  const esc = (e) => { if (e.key === "Escape") close(); };
  addEventListener("keydown", esc);
  on("#shareClose", close);
  panel.onclick = (e) => { if (e.target === panel) close(); };
}
