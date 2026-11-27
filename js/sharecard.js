// Share card: renders a 1200x630 card (scene snapshot + copy) to a canvas,
// then downloads it or hands it to the Web Share API.
// Server-rendered OG cards for link previews are a separate endpoint
// (/og in both backends) — see docs/ARCHITECTURE.md.
import { COPY, fmt } from "./config.js";

export async function shareCard({ snapshot, stillMs, withN, pct }) {
  const W = 1200, H = 630;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d");
  if (snapshot) g.drawImage(snapshot, 0, 0, W, H);
  const grad = g.createLinearGradient(0, H * 0.35, 0, H);
  grad.addColorStop(0, "rgba(6,8,18,0)");
  grad.addColorStop(1, "rgba(6,8,18,0.88)");
  g.fillStyle = grad; g.fillRect(0, 0, W, H);

  g.fillStyle = "#ffd9a0";
  g.font = "italic 700 84px Georgia, serif";
  g.textAlign = "left";
  g.fillText(fmt(stillMs), 72, H - 210);

  g.fillStyle = "#e8e4da";
  g.font = "italic 34px Georgia, serif";
  g.fillText(`still, with ${withN.toLocaleString()} strangers`, 74, H - 150);

  g.fillStyle = "#8a94b0";
  g.font = "24px ui-monospace, Menlo, monospace";
  g.fillText(`calmer than ${pct}% of today's visitors`, 74, H - 100);
  g.fillText(COPY.siteUrl().replace(/^https?:\/\//, ""), 74, H - 56);

  const blob = await new Promise(r => c.toBlob(r, "image/png"));
  const file = new File([blob], "the-quiet-room.png", { type: "image/png" });
  const text = COPY.shareText(stillMs, withN, pct);
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], text }); return; } catch {}
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "the-quiet-room.png";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
