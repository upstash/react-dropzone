// Renders scene.html to the README GIFs: steps the scene frame by frame in headless Chromium,
// then encodes with a two-pass ffmpeg palette.
//
//   bun install && bun render.ts                 both themes -> ../assets/demo.gif, demo-dark.gif
//   bun render.ts --theme dark                   one theme
//   bun render.ts --stills 2.5,9.2 --out /tmp/x  PNG stills at those seconds, no GIF
//
// Needs ffmpeg on PATH and Playwright's Chromium (`bunx playwright-core install chromium`).
import { chromium } from 'playwright-core';
import { mkdtempSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    theme: { type: 'string' },
    fps: { type: 'string', default: '30' },
    stills: { type: 'string' },
    out: { type: 'string' },
    colors: { type: 'string', default: '128' },
  },
});

const here = import.meta.dir;
const scene = 'file://' + resolve(here, 'scene.html');
const assets = resolve(here, '../assets');
const fps = Number(values.fps);
const themes = values.theme ? [values.theme] : ['light', 'dark'];
const W = 800;
const H = 580;

const browser = await chromium.launch();
try {
  for (const theme of themes) {
    const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 2 });
    await page.goto(`${scene}?theme=${theme}`);
    await page.evaluate(() => document.fonts.ready);
    const loop = await page.evaluate(() => (window as any).LOOP as number);

    if (values.stills) {
      const dir = values.out ?? mkdtempSync(join(tmpdir(), 'dropzone-stills-'));
      mkdirSync(dir, { recursive: true });
      for (const s of values.stills.split(',').map(Number)) {
        await page.evaluate((t) => (window as any).render(t), s);
        await page.screenshot({ path: join(dir, `${theme}-${s.toFixed(2)}.png`) });
      }
      console.log(`${theme}: stills in ${dir}`);
      continue;
    }

    const dir = mkdtempSync(join(tmpdir(), 'dropzone-frames-'));
    const frames = Math.round(loop * fps);
    for (let i = 0; i < frames; i++) {
      await page.evaluate((t) => (window as any).render(t), i / fps);
      await page.screenshot({ path: join(dir, `f${String(i).padStart(4, '0')}.png`) });
    }
    await page.close();

    const gif = join(assets, theme === 'dark' ? 'demo-dark.gif' : 'demo.gif');
    const input = ['-framerate', String(fps), '-i', join(dir, 'f%04d.png')];
    const scale = `scale=${W}:-1:flags=lanczos`;
    const palette = join(dir, 'palette.png');
    await ffmpeg([...input, '-vf', `${scale},palettegen=max_colors=${values.colors}:stats_mode=full`, palette]);
    await ffmpeg([...input, '-i', palette, '-lavfi', `${scale}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`, '-loop', '0', gif]);
    rmSync(dir, { recursive: true, force: true });
    console.log(`${theme}: ${gif} (${(statSync(gif).size / 1e6).toFixed(2)} MB, ${frames} frames, ${fps} fps, ${loop}s)`);
  }
} finally {
  await browser.close();
}

async function ffmpeg(args: string[]) {
  const proc = Bun.spawn(['ffmpeg', '-v', 'error', '-y', ...args], { stdout: 'inherit', stderr: 'inherit' });
  if ((await proc.exited) !== 0) throw new Error(`ffmpeg failed: ${args.join(' ')}`);
}
