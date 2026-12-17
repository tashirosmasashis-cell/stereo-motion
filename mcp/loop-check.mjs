#!/usr/bin/env node
// 永久ループの検査：node mcp/loop-check.mjs 絵.png [絵2.png …]
//   よくある凡ミス＝「最後のコマと最初のコマが同じ絵」で、くり返すと同じ絵が2コマ続いてカクッと止まる。
//   それが起きていないことを、4つの動きそれぞれで確かめる：
//   ① 書き出した動画のコマ数が、ちょうど 1周×周回数×枚数 のコマ数（N）
//   ② 描かない「N コマ目」が 0 コマ目とまったく同じ（＝ここで1周がぴったり閉じている）
//   ③ 最後のコマ（N-1）は 0 コマ目と違う（＝同じ絵が2コマ続かない）
//   ④ 出した動画そのものを読み戻して、最後→最初の変わり方が、その前後のコマの変わり方と同じくらい（飛ばない）。同じ絵が続いて止まる方は、圧縮のゆらぎで差に出ないので ① の動画のコマ数で見る
//   渡した絵は全部見る（2026-12-17・前は2枚目からを見ていなかった）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeVideo, close, session } from './core.mjs';

const images = process.argv.slice(2);
if (!images.length) { console.error('使い方：node mcp/loop-check.mjs 絵.png [絵2.png …]'); process.exit(2); }

/** 動画のコマ（小さい白黒）を読み、となり同士の変わり方を返す */
const W = 270;
function seamOf(file) {
  const h = Number(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file]).toString().trim().split(',').reduce((w, hh) => (Math.round((W * hh) / w / 2) * 2)));
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', `scale=${W}:${h}`, '-pix_fmt', 'gray', '-f', 'rawvideo', '-'], { maxBuffer: 2 ** 30 });
  const size = W * h, n = raw.length / size;
  const d = (a, b) => { let s = 0; for (let k = 0; k < size; k++) s += Math.abs(raw[a * size + k] - raw[b * size + k]); return s / size; };
  return { n, seam: d(n - 1, 0), before: d(n - 2, n - 1), after: d(0, 1) };
}

let bad = 0;
try {
  for (const image of images) for (const motion of ['sway-x', 'sway-y', 'cw', 'ccw']) {
    const out = path.join(os.tmpdir(), `loop-check-${motion}.mp4`);
    // 文字の重ね（残り秒数・最後の文）は動画が頭に戻ると最初に戻るので、絵だけの形で調べる
    const r = await makeVideo({ image, out, settings: { motion, cycles: 1, width: 1080, period: 3.3 } });
    const { page } = await session();
    const res = await page.evaluate(() => {
      const sm = window.stereoMotion;
      const N = sm.frameCount();
      const px = (i) => {
        sm.frame(i, 'image/png');
        const c = document.querySelector('#out');
        return c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      };
      const diff = (a, b) => { let d = 0; for (let k = 0; k < a.length; k += 4) d += Math.abs(a[k] - b[k]) + Math.abs(a[k + 1] - b[k + 1]) + Math.abs(a[k + 2] - b[k + 2]); return d / (a.length / 4); };
      const f0 = px(0), fN = px(N), fL = px(N - 1), f1 = px(1);
      sm.release();
      return { N, closeN: diff(f0, fN), lastToFirst: diff(fL, f0), firstToSecond: diff(f0, f1) };
    });
    const count = Number(execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', out]).toString().trim());
    const ok1 = count === res.N, ok2 = res.closeN === 0, ok3 = res.lastToFirst > 0 && res.lastToFirst < res.firstToSecond * 3;
    const v = seamOf(out);
    const ok4 = v.n === res.N && v.seam > Math.min(v.before, v.after) / 3 && v.seam < Math.max(v.before, v.after) * 3;
    if (!(ok1 && ok2 && ok3 && ok4)) bad++;
    console.log(`${ok1 && ok2 && ok3 && ok4 ? '✅' : '❌'} ${path.basename(image)} ${motion}: 動画の継ぎ目 ${v.seam.toFixed(2)}（前 ${v.before.toFixed(2)}・後 ${v.after.toFixed(2)}）${ok4 ? '' : '（つながっていない）'}・ コマ数 ${count}/${res.N}${ok1 ? '' : '（違う）'}・N コマ目＝0 コマ目の差 ${res.closeN.toFixed(3)}${ok2 ? '' : '（閉じていない）'}・最後→最初の差 ${res.lastToFirst.toFixed(2)}（となりのコマどうし ${res.firstToSecond.toFixed(2)}）${res.lastToFirst > 0 ? '' : '＝同じ絵が2コマ続く'}`);
    fs.rmSync(out, { force: true });
  }
} finally {
  await close();
}
process.exit(bad ? 1 : 0);
