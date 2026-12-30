// Records the tour on the phone layout as a 1080x1920 video. Needs ffmpeg and a current build.
// Usage: npm run build && node scripts/record-tour.mjs tmp/tour.mp4 [speed]
// The middle frame of each stop is saved next to the video as stop-NN.png.
// The page runs on a stepped clock: each video frame advances the app by STEP ms and is captured once its
// map and elevation tiles are in. The result is the real app, played faster than live (1.8 times by default), without dropped frames.
import { chromium } from 'playwright';
import { preview } from 'vite';
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const out = process.argv[2] ?? 'tmp/tour.mp4';
const [FPS, END_MS] = [30, 4800];
const STEP = Math.round((1000 / FPS) * Number(process.argv[3] ?? 1.8));
const DIR = 'tmp/tour-frames';
// Parts recorded side by side, as [first stop, stop after the last]; 11 is the ending. A part starts by
// playing the stop before it off camera, so its first frame follows the last frame of the previous part.
const PARTS = [[1, 4], [4, 7], [7, 9], [9, 12]];
rmSync(DIR, { recursive: true, force: true });
mkdirSync(DIR, { recursive: true });
const server = await preview({ preview: { port: 0, strictPort: false } });
const url = server.resolvedUrls.local[0];
const args = ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'];

async function record([from, to], part) {
  const browser = await chromium.launch({ args });
  const context = await browser.newContext({ viewport: { width: 432, height: 768 }, deviceScaleFactor: 2.5, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  page.on('pageerror', (e) => { throw e; });
  await page.clock.install();
  await page.goto(url);
  await page.waitForSelector('body[data-ready="true"]', { state: 'attached', timeout: 25000 });
  await page.clock.pauseAt(new Date(Date.now() + 5000));
  const index = () => page.evaluate(() => window.riverMap.tour.status.index + 1);
  const step = async () => {
    await page.clock.runFor(STEP);
    for (let i = 0; i < 80 && !(await page.evaluate(() => window.riverMap.map.areTilesLoaded())); i++) {
      await new Promise((r) => setTimeout(r, 25));
      await page.clock.runFor(1);
    }
  };
  await page.evaluate((n) => window.riverMap.tour.start(n), Math.max(0, from - 2));
  if (from > 1) while (await index() < from) await step();
  const marks = {};
  let ended = 0;
  let n = 0;
  for (; ; n++) {
    const now = await page.evaluate(() => ({ at: window.riverMap.tour.status.index + 1, arrived: window.riverMap.tour.status.arrived }));
    if (now.at >= to || ended > END_MS) break;
    if (now.at === 11 && now.arrived) ended += STEP;
    if (now.arrived) (marks[now.at] ??= []).push(n);
    await page.screenshot({ path: `${DIR}/${part}-${String(n).padStart(5, '0')}.jpg`, type: 'jpeg', quality: 95 });
    await step();
  }
  await browser.close();
  return { n, marks };
}

const parts = await Promise.all(PARTS.map(record));
await server.close();
const list = parts.flatMap(({ n }, p) => Array.from({ length: n }, (_, i) => `file '${p}-${String(i).padStart(5, '0')}.jpg'\nduration ${1 / FPS}`));
writeFileSync(`${DIR}/list.txt`, list.join('\n'));
const run = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-i', `${DIR}/list.txt`, '-r', String(FPS), '-vf', 'scale=out_color_matrix=bt709:out_range=tv',
  '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-movflags', '+faststart', out], { stdio: 'inherit' });
// The middle frame of each stop, for a visual check.
const middle = Object.fromEntries(parts.flatMap(({ marks }, p) => Object.entries(marks).map(([s, f]) => [s, `${DIR}/${p}-${String(f[f.length >> 1]).padStart(5, '0')}.jpg`])));
for (const [stop, file] of Object.entries(middle)) spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', file, path.join(path.dirname(out), `stop-${stop.padStart(2, '0')}.png`)], { stdio: 'inherit' });
console.log(`${out}: ${list.length} frames, ${(list.length / FPS).toFixed(1)} s`, middle);
process.exit(run.status ?? 1);
