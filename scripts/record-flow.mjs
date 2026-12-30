// Records the load intro, about 10 s of steady flow, and a look at the flow in 3D. Needs ffmpeg and a current build.
// Usage: npm run build && node scripts/record-flow.mjs tmp/flow [mobile|desktop]
// The page runs on a stepped clock that advances 1/30 s per video frame, so the video plays at real speed without dropped frames.
import { chromium } from 'playwright';
import { preview } from 'vite';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';

const OUT = process.argv[2] ?? 'tmp/flow';
const LAYOUTS = {
  mobile: { viewport: { width: 432, height: 768 }, deviceScaleFactor: 2.5, isMobile: true, hasTouch: true },
  desktop: { viewport: { width: 1920, height: 1080 } },
};
const [STEADY, FLIGHT] = [10 * 30, 8 * 30];
mkdirSync(OUT, { recursive: true });
const server = await preview({ preview: { port: 0, strictPort: false } });
const url = server.resolvedUrls.local[0];

async function record(name) {
  const browser = await chromium.launch({ args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
  const page = await (await browser.newContext(LAYOUTS[name])).newPage();
  page.on('pageerror', (e) => { throw e; });
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.clock.pauseAt(new Date('2026-01-01T00:00:01Z'));
  await page.goto(url);
  const file = `${OUT}/intro-${name}.mp4`;
  const ffmpeg = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-framerate', '30', '-c:v', 'mjpeg', '-i', '-', '-vf', 'scale=out_color_matrix=bt709:out_range=tv',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-movflags', '+faststart', file], { stdio: ['pipe', 'inherit', 'inherit'] });
  const state = () => page.evaluate(() => { const r = window.riverMap; return r ? { phase: r.flow.status.phase, front: r.flow.status.front, loaded: r.map.areTilesLoaded() } : null; });
  let ms = 0;
  const step = async () => {
    ms += 100;                                      // 33, 33, 34 ms
    await page.clock.runFor(Math.floor(ms / 3)); ms %= 3;
    for (let i = 0; i < 120 && !(await state())?.loaded; i++) { await new Promise((r) => setTimeout(r, 20)); await page.clock.runFor(1); }
  };
  const shoot = async (still) => {
    const image = await page.screenshot({ type: 'jpeg', quality: 95 });
    if (!ffmpeg.stdin.write(image)) await new Promise((r) => ffmpeg.stdin.once('drain', r));
    if (still) await page.screenshot({ path: `${OUT}/${still}.png` });
  };
  // Until the page is ready the network is slower than the stepped clock.
  for (let i = 0; i < 2000; i++) { const s = await state(); if (s && s.phase === 'running') break; await new Promise((r) => setTimeout(r, 15)); await page.clock.runFor(4); }
  let n = 0;
  const marks = { intro: 0 };
  let still = name === 'desktop' ? 'frame-1' : null;
  for (;; n++) {
    const s = await state();
    if (s.phase === 'done') break;
    const mid = still && s.front > 0.45;
    await shoot(mid ? still : null);
    if (mid) still = null;
    await step();
  }
  marks.steady = n;
  for (let i = 0; i < STEADY; i++, n++) { await shoot(null); await step(); }
  marks.terrain = n;
  await page.evaluate(() => document.querySelector('#terrain-toggle').click());
  for (let i = 0; i < FLIGHT; i++, n++) { await shoot(name === 'desktop' && i === FLIGHT - 30 ? 'frame-2' : null); await step(); }
  ffmpeg.stdin.end();
  const code = await new Promise((r) => ffmpeg.on('close', r));
  await browser.close();
  if (code) throw new Error(`ffmpeg exited with ${code}`);
  console.log(`${file}: ${n} frames, ${(n / 30).toFixed(1)} s, sections start at frame`, marks);
}
await Promise.all((process.argv[3] ? [process.argv[3]] : Object.keys(LAYOUTS)).map(record));
await server.close();
process.exit(0);
