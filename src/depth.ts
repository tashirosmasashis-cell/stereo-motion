// 1枚の絵の下ごしらえ：奥行きを推し量り、描画で使う4枚（色・奥行き・背景の色・背景の奥行き）を作る。
// 全部ブラウザの中で動く（絵はどこにも送らない）。モデルは Hugging Face から取り、ブラウザに残る。
import { pipeline, env, RawImage } from '@huggingface/transformers';

env.allowLocalModels = false;

// Depth Anything V2 Small（Apache-2.0）。Base・Large は商用不可なので使わない。版を固定する。
const MODEL = 'onnx-community/depth-anything-v2-small';
const REVISION = '4472b7362082ad9968fee890ca0f1e5aca36b93d';

// 下ごしらえの大きさ（長い辺）。描くときの色は元の大きさのまま使う。
const WORK = 1024;

export type Prepared = {
  name: string;
  width: number; // 元の絵
  height: number;
  color: ImageBitmap;
  workW: number;
  workH: number;
  depth: Float32Array; // 0..1・1＝一番手前（ふちを守って大きくし、手前を少し太らせた物）
  bgDepth: Float32Array; // 手前の物を取り除いた奥行き
  bgColor: Uint8ClampedArray; // 手前の物を取り除いて背景で埋めた色（RGBA・下ごしらえの大きさ）
  focus: number; // 真ん中あたりの深さ（回る軸のはじめの値）
  hasAlpha: boolean; // 透明な所がある絵（透過PNGなど）＝透明のまま立体視にする
  // 背景と人物を別々に入れた時の人物（手前の層）。背景（上の color・depth…）を描いてから、人物を自分の奥行きで重ねる
  front?: Front;
};

/** 手前の層（切り抜いた人物）：色は透明度つき・奥行きは人物の外まで途切れずに伸ばした物（ふちに崖を作らない） */
export type Front = {
  color: ImageBitmap; // 透明度を掛けた色（元の大きさ）
  depth: Float32Array; // 0..1（下ごしらえの大きさ）
};

type Estimator = (img: RawImage) => Promise<{ depth: RawImage }>;
let estimator: Promise<Estimator> | null = null;

export function loadModel(onProgress?: (msg: string) => void): Promise<Estimator> {
  if (estimator) return estimator;
  const webgpu = typeof navigator !== 'undefined' && 'gpu' in navigator;
  const make = (device: 'webgpu' | 'wasm') =>
    pipeline('depth-estimation', MODEL, {
      revision: REVISION,
      device,
      dtype: device === 'webgpu' ? 'fp16' : 'q8',
      progress_callback: (p: { status: string; progress?: number; file?: string }) => {
        if (p.status === 'progress' && p.progress != null) onProgress?.(`モデルを読み込み中 ${Math.round(p.progress)}%`);
      },
    }) as unknown as Promise<Estimator>;
  estimator = (webgpu ? make('webgpu').catch(() => make('wasm')) : make('wasm')).catch((e) => {
    estimator = null;
    throw e;
  });
  return estimator;
}

/** 絵を読み、下ごしらえの大きさの RGBA を作る。size を渡すとその大きさ（背景と人物を同じ大きさにそろえる） */
async function readImage(file: Blob, size?: { width: number; height: number; workW: number; workH: number }) {
  // 色は「透明度を掛けた色」で読む（ふちに黒い・白い縁取りが出ない）
  let color = await createImageBitmap(file, { premultiplyAlpha: 'premultiply' });
  if (size && (color.width !== size.width || color.height !== size.height)) {
    const big = await createImageBitmap(file, { premultiplyAlpha: 'premultiply', resizeWidth: size.width, resizeHeight: size.height, resizeQuality: 'high' });
    color.close();
    color = big;
  }
  const width = color.width, height = color.height;
  const scale = Math.min(1, WORK / Math.max(width, height));
  const workW = size?.workW ?? Math.max(16, Math.round(width * scale)), workH = size?.workH ?? Math.max(16, Math.round(height * scale));
  // OffscreenCanvas が無いブラウザ（古めの Safari など）でも動くように、ふつうの canvas を使う
  const cv = document.createElement('canvas');
  cv.width = workW;
  cv.height = workH;
  const ctx = cv.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(color, 0, 0, workW, workH);
  const rgba = ctx.getImageData(0, 0, workW, workH).data;
  return { color, width, height, workW, workH, rgba };
}

/** 奥行きを推し量る（0..1・1＝手前）。mask があれば、その印の所だけで 0..1 にそろえる */
async function estimate(seen: Uint8ClampedArray, W: number, H: number, mask: Uint8Array | undefined, onProgress?: (msg: string) => void) {
  const run = await loadModel(onProgress);
  onProgress?.('奥行きを推し量り中');
  const raw = new RawImage(new Uint8ClampedArray(seen), W, H, 4).rgb();
  const { depth: dimg } = await run(raw);
  return toFloat(dimg, W, H, mask);
}

const grayOf = (seen: Uint8ClampedArray, n: number) => {
  const g = new Float32Array(n);
  for (let i = 0; i < n; i++) g[i] = (seen[i * 4] * 0.299 + seen[i * 4 + 1] * 0.587 + seen[i * 4 + 2] * 0.114) / 255;
  return g;
};

export async function prepare(file: Blob, name: string, onProgress?: (msg: string) => void): Promise<Prepared> {
  const { color, width, height, workW, workH, rgba } = await readImage(file);
  // 透明な所がある絵か（ほんの少しの半透明は数えない）
  let clear = 0;
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] < 250) clear++;
  const hasAlpha = clear > workW * workH * 0.002;
  const opaque = new Uint8Array(workW * workH);
  for (let i = 0; i < opaque.length; i++) opaque[i] = rgba[i * 4 + 3] >= 128 ? 1 : 0;
  const solid = new Uint8Array(workW * workH);
  for (let i = 0; i < solid.length; i++) solid[i] = rgba[i * 4 + 3] >= 250 ? 1 : 0;
  // 奥行きを読むときは、透明な所を灰色にして重ねた絵を見せる（真っ黒・真っ白の背景に引きずられない）
  const seen = new Uint8ClampedArray(rgba);
  if (hasAlpha) {
    for (let i = 0; i < workW * workH; i++) {
      const a = rgba[i * 4 + 3] / 255;
      for (let c = 0; c < 3; c++) seen[i * 4 + c] = rgba[i * 4 + c] * a + 128 * (1 - a);
      seen[i * 4 + 3] = 255;
    }
  }

  const d0 = await estimate(seen, workW, workH, hasAlpha ? opaque : undefined, onProgress);
  return { name, width, height, color, workW, workH, ...shape(rgba, seen, d0, workW, workH, hasAlpha, opaque, solid, onProgress) };
}

/** 色と推し量った奥行きから、描画で使う奥行き・背景の奥行き・背景の色・回る軸を作る（1枚の絵の時も、層の背景の時も同じ） */
function shape(rgba: Uint8ClampedArray, seen: Uint8ClampedArray, d0: Float32Array, workW: number, workH: number, hasAlpha: boolean, opaque: Uint8Array, solid: Uint8Array, onProgress?: (msg: string) => void) {
  onProgress?.('ふちを整え中');
  const gray = grayOf(seen, workW * workH);
  const r = Math.max(2, Math.round(workW / 160));
  const guided = guidedFilter(gray, d0, workW, workH, r, 1e-4);
  normalize(guided, hasAlpha ? opaque : undefined);
  // ふちの線を本体と同じ深さにする（線が背景に置き去りにならない）
  const depth = maxFilter(guided, workW, workH, Math.max(1, Math.round(workW / 220)));
  if (hasAlpha) {
    // 透明な所は一番奥、被写体はそれより少し手前（ふちの外が被写体に引き伸ばされない）
    for (let i = 0; i < depth.length; i++) depth[i] = opaque[i] ? 0.05 + 0.95 * Math.min(1, Math.max(0, depth[i])) : 0;
  }
    // ふちの崖をなだらかにする（崖があると、ふちの1点が帯状に引き伸ばされる）
    const soft = boxBlur(depth, workW, workH, Math.max(2, Math.round(workW / 170)));
    for (let i = 0; i < depth.length; i++) depth[i] = soft[i];

  onProgress?.('背景を作り中');
  // 背景の奥行き＝広めに「一番奥」を取ってから、なめらかにする
  const R = Math.max(4, Math.round(workW * 0.04));
  const bgDepth = boxBlur(minFilter(depth, workW, workH, R), workW, workH, Math.round(R / 2));
  for (let i = 0; i < bgDepth.length; i++) bgDepth[i] = Math.min(bgDepth[i], depth[i]);
  // 手前の物＝背景より一段手前にある所。少し広げてから、そこを周りの背景の色で埋める
  const mask = new Uint8Array(workW * workH);
  for (let i = 0; i < mask.length; i++) mask[i] = depth[i] - bgDepth[i] > 0.04 ? 1 : 0;
  const grown = maxFilterU8(mask, workW, workH, Math.max(2, Math.round(workW / 300)));
  // 透明な所は、背景の色の元にしない（穴として周りの被写体の色で埋める）
  if (hasAlpha) for (let i = 0; i < grown.length; i++) if (!solid[i]) grown[i] = 1;
  const bgColor = pushPull(rgba, grown, workW, workH);

  return { depth, bgDepth, bgColor, focus: centerFocus(depth, workW, workH, hasAlpha ? opaque : undefined), hasAlpha };
}

// 人物の中の凹凸の大きさ（奥行き 0..1 のうち）・人物を背景の足元より少し手前に置く分
const RELIEF = 0.1, GAP = 0.02;

/**
 * 背景（人物を消して描き足した絵・不透明）と人物（切り抜いた透過の絵）の2枚から下ごしらえする。
 * - 背景は背景だけで奥行きを推し量る（人物のこぶも穴も無い）。
 * - 人物は「背景に重ねた絵」で推し量った奥行きから、人物の中の凹凸だけを取り、足元（人物のいちばん下）を
 *   そこの背景の奥行きにそろえて置く＝背景から急に飛び出す崖にも、板のようにもならない。
 * - 人物の奥行きは人物の外まで途切れずに伸ばす＝ふちに崖ができない（ふちの1点が引き伸ばされない）。
 */
export async function prepareLayers(backFile: Blob, personFile: Blob, name: string, onProgress?: (msg: string) => void): Promise<Prepared> {
  onProgress?.('背景を読み中');
  const back = await readImage(backFile);
  const { width, height, workW: W, workH: H } = back;
  const person = await readImage(personFile, { width, height, workW: W, workH: H });
  const n = W * H;
  const brgba = back.rgba, prgba = person.rgba;
  // 背景は不透明として扱う（万一透明があれば灰色を敷く）
  const bseen = new Uint8ClampedArray(brgba);
  for (let i = 0; i < n; i++) {
    const a = brgba[i * 4 + 3] / 255;
    for (let c = 0; c < 3; c++) bseen[i * 4 + c] = brgba[i * 4 + c] * a + 128 * (1 - a);
    bseen[i * 4 + 3] = 255;
  }
  // 人物を背景に重ねた絵（元の絵と同じ見え方）
  const alpha = new Float32Array(n);
  const seen = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const a = prgba[i * 4 + 3] / 255;
    alpha[i] = a;
    for (let c = 0; c < 3; c++) seen[i * 4 + c] = prgba[i * 4 + c] * a + bseen[i * 4 + c] * (1 - a);
    seen[i * 4 + 3] = 255;
  }
  const inside = new Uint8Array(n);
  let count = 0;
  for (let i = 0; i < n; i++) if (alpha[i] >= 0.5) { inside[i] = 1; count++; }
  if (count < n * 0.002) throw new Error('人物の絵に人物（透明でない所）が見つかりません');

  onProgress?.('背景の奥行きを推し量り中');
  const dBack = await estimate(bseen, W, H, undefined, onProgress);
  const all = new Uint8Array(n).fill(1);
  const backShape = shape(bseen, bseen, dBack, W, H, false, all, all, onProgress);

  onProgress?.('人物の奥行きを推し量り中');
  const dAll = await estimate(seen, W, H, undefined, onProgress);
  // 人物の中の凹凸：人物の中の値の広がり（5〜95%）で割って RELIEF に収める
  const vals: number[] = [];
  for (let i = 0; i < n; i++) if (inside[i]) vals.push(dAll[i]);
  vals.sort((a, b) => a - b);
  const q = (p: number) => vals[Math.min(vals.length - 1, Math.floor(vals.length * p))];
  const spread = Math.max(0.05, q(0.95) - q(0.05));
  // 足元＝人物のいちばん下の帯（高さの 3%）。そこの背景の奥行きと、人物の凹凸の値
  let yLow = 0;
  for (let y = H - 1; y >= 0 && !yLow; y--) for (let x = 0; x < W; x++) if (inside[y * W + x]) { yLow = y; break; }
  const band = Math.max(2, Math.round(H * 0.03));
  const footBack: number[] = [], footRel: number[] = [];
  for (let y = Math.max(0, yLow - band); y <= yLow; y++)
    for (let x = 0; x < W; x++) { const i = y * W + x; if (inside[i]) { footBack.push(backShape.depth[i]); footRel.push(dAll[i]); } }
  const med = (a: number[]) => { const s = [...a].sort((p, r) => p - r); return s.length ? s[Math.floor(s.length / 2)] : 0; };
  const base = med(footBack) + GAP, relFoot = med(footRel);
  const fd = new Float32Array(n);
  for (let i = 0; i < n; i++) fd[i] = Math.min(1, Math.max(0, base + ((dAll[i] - relFoot) / spread) * RELIEF));
  // 人物の色の境目に沿って整え、人物の外へ途切れずに伸ばし、なだらかにする
  const gray = grayOf(seen, n);
  const guided = guidedFilter(gray, fd, W, H, Math.max(2, Math.round(W / 160)), 1e-4);
  const filled = fillFloat(guided, inside, W, H);
  const soft = boxBlur(filled, W, H, Math.max(2, Math.round(W / 200)));
  // 背景より奥へは置かない（人物が背景の向こうへ沈んで見えない）
  for (let i = 0; i < n; i++) if (alpha[i] > 0) soft[i] = Math.min(1, Math.max(soft[i], backShape.bgDepth[i]));

  // 回る軸＝人物の深さ（人物のまわりを回る）
  const pd: number[] = [];
  for (let i = 0; i < n; i++) if (inside[i]) pd.push(soft[i]);
  const focus = med(pd);
  return { name, width, height, color: back.color, workW: W, workH: H, ...backShape, focus, hasAlpha: false, front: { color: person.color, depth: soft } };
}

/** 印の無い所の値を、印のある所の値で埋める（ピラミッドで縮めて広げる＝どれだけ離れていても途切れない） */
function fillFloat(v: Float32Array, known: Uint8Array, W: number, H: number): Float32Array {
  type L = { w: number; h: number; c: Float32Array; a: Float32Array };
  const lv: L[] = [];
  const c0 = new Float32Array(W * H), a0 = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) { a0[i] = known[i] ? 1 : 0; c0[i] = known[i] ? v[i] : 0; }
  lv.push({ w: W, h: H, c: c0, a: a0 });
  while (lv[lv.length - 1].w > 1 || lv[lv.length - 1].h > 1) {
    const p = lv[lv.length - 1];
    const w = Math.max(1, Math.ceil(p.w / 2)), h = Math.max(1, Math.ceil(p.h / 2));
    const c = new Float32Array(w * h), a = new Float32Array(w * h);
    for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) { const s = y * p.w + x, d = (y >> 1) * w + (x >> 1); a[d] += p.a[s]; c[d] += p.c[s]; }
    lv.push({ w, h, c, a });
  }
  for (let l = lv.length - 2; l >= 0; l--) {
    const f = lv[l], g = lv[l + 1];
    for (let y = 0; y < f.h; y++) for (let x = 0; x < f.w; x++) {
      const s = y * f.w + x, d = (y >> 1) * g.w + (x >> 1);
      const k = Math.min(1, f.a[s]);
      const mine = f.a[s] > 0 ? f.c[s] / f.a[s] : 0, up = g.a[d] > 0 ? g.c[d] / g.a[d] : 0;
      f.c[s] = mine * k + up * (1 - k);
      f.a[s] = 1;
    }
  }
  return lv[0].c;
}

function toFloat(img: RawImage, W: number, H: number, mask?: Uint8Array): Float32Array {
  const src = img; // 大きさが違えば下で引き伸ばす
  const out = new Float32Array(W * H);
  const sw = src.width, sh = src.height, ch = src.channels;
  for (let y = 0; y < H; y++) {
    const sy = Math.min(sh - 1, (y + 0.5) * (sh / H) - 0.5);
    const y0 = Math.max(0, Math.floor(sy)), y1 = Math.min(sh - 1, y0 + 1), fy = Math.max(0, sy - y0);
    for (let x = 0; x < W; x++) {
      const sx = Math.min(sw - 1, (x + 0.5) * (sw / W) - 0.5);
      const x0 = Math.max(0, Math.floor(sx)), x1 = Math.min(sw - 1, x0 + 1), fx = Math.max(0, sx - x0);
      const p = (xx: number, yy: number) => src.data[(yy * sw + xx) * ch] as number;
      const v = (p(x0, y0) * (1 - fx) + p(x1, y0) * fx) * (1 - fy) + (p(x0, y1) * (1 - fx) + p(x1, y1) * fx) * fy;
      out[y * W + x] = v / 255;
    }
  }
  normalize(out, mask);
  return out;
}

// 0..1 にそろえる（mask があれば、その印の所だけで最小・最大を決める）
function normalize(a: Float32Array, mask?: Uint8Array) {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < a.length; i++) { if (mask && !mask[i]) continue; const v = a[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
  if (lo === Infinity) { lo = 0; hi = 1; }
  const s = hi > lo ? 1 / (hi - lo) : 0;
  for (let i = 0; i < a.length; i++) a[i] = Math.min(1, Math.max(0, (a[i] - lo) * s));
}

// 箱のぼかし（積分像・半径 r）
function boxBlur(a: Float32Array, W: number, H: number, r: number): Float32Array {
  const I = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) {
    let row = 0;
    for (let x = 0; x < W; x++) { row += a[y * W + x]; I[(y + 1) * (W + 1) + x + 1] = I[y * (W + 1) + x + 1] + row; }
  }
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1);
    for (let x = 0; x < W; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(W, x + r + 1);
      const s = I[y1 * (W + 1) + x1] - I[y0 * (W + 1) + x1] - I[y1 * (W + 1) + x0] + I[y0 * (W + 1) + x0];
      out[y * W + x] = s / ((x1 - x0) * (y1 - y0));
    }
  }
  return out;
}

// 色の絵のふちに沿って奥行きを整える（He らのガイド付きフィルタ・白黒の案内）
function guidedFilter(I: Float32Array, p: Float32Array, W: number, H: number, r: number, eps: number): Float32Array {
  const n = W * H;
  const II = new Float32Array(n), Ip = new Float32Array(n);
  for (let i = 0; i < n; i++) { II[i] = I[i] * I[i]; Ip[i] = I[i] * p[i]; }
  const mI = boxBlur(I, W, H, r), mp = boxBlur(p, W, H, r), mII = boxBlur(II, W, H, r), mIp = boxBlur(Ip, W, H, r);
  const a = new Float32Array(n), b = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = mII[i] - mI[i] * mI[i], c = mIp[i] - mI[i] * mp[i];
    a[i] = c / (v + eps);
    b[i] = mp[i] - a[i] * mI[i];
  }
  const ma = boxBlur(a, W, H, r), mb = boxBlur(b, W, H, r);
  const q = new Float32Array(n);
  for (let i = 0; i < n; i++) q[i] = ma[i] * I[i] + mb[i];
  return q;
}

function sepFilter(a: Float32Array, W: number, H: number, r: number, pick: (m: number, v: number) => number, init: number) {
  const t = new Float32Array(W * H), out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let m = init;
    for (let k = Math.max(0, x - r); k <= Math.min(W - 1, x + r); k++) m = pick(m, a[y * W + k]);
    t[y * W + x] = m;
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let m = init;
    for (let k = Math.max(0, y - r); k <= Math.min(H - 1, y + r); k++) m = pick(m, t[k * W + x]);
    out[y * W + x] = m;
  }
  return out;
}
const maxFilter = (a: Float32Array, W: number, H: number, r: number) => sepFilter(a, W, H, r, Math.max, -Infinity);
const minFilter = (a: Float32Array, W: number, H: number, r: number) => sepFilter(a, W, H, r, Math.min, Infinity);
function maxFilterU8(m: Uint8Array, W: number, H: number, r: number): Uint8Array {
  const f = new Float32Array(m.length);
  for (let i = 0; i < m.length; i++) f[i] = m[i];
  const g = maxFilter(f, W, H, r);
  const out = new Uint8Array(m.length);
  for (let i = 0; i < m.length; i++) out[i] = g[i] > 0 ? 1 : 0;
  return out;
}

// 印の付いた所（手前の物）を、周りの色で埋める（ピラミッドで縮めて広げる＝穴の大きさによらず埋まる）
function pushPull(rgba: Uint8ClampedArray, hole: Uint8Array, W: number, H: number): Uint8ClampedArray {
  type L = { w: number; h: number; c: Float32Array; a: Float32Array };
  const lv: L[] = [];
  const c0 = new Float32Array(W * H * 3), a0 = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const k = hole[i] ? 0 : 1;
    a0[i] = k;
    c0[i * 3] = rgba[i * 4] * k; c0[i * 3 + 1] = rgba[i * 4 + 1] * k; c0[i * 3 + 2] = rgba[i * 4 + 2] * k;
  }
  lv.push({ w: W, h: H, c: c0, a: a0 });
  while (lv[lv.length - 1].w > 1 || lv[lv.length - 1].h > 1) {
    const p = lv[lv.length - 1];
    const w = Math.max(1, Math.ceil(p.w / 2)), h = Math.max(1, Math.ceil(p.h / 2));
    const c = new Float32Array(w * h * 3), a = new Float32Array(w * h);
    for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) {
      const s = y * p.w + x, d = (y >> 1) * w + (x >> 1);
      a[d] += p.a[s];
      c[d * 3] += p.c[s * 3]; c[d * 3 + 1] += p.c[s * 3 + 1]; c[d * 3 + 2] += p.c[s * 3 + 2];
    }
    lv.push({ w, h, c, a });
  }
  // 粗い段から細かい段へ：重みが足りない所を粗い段の色で補う
  for (let l = lv.length - 2; l >= 0; l--) {
    const f = lv[l], g = lv[l + 1];
    for (let y = 0; y < f.h; y++) for (let x = 0; x < f.w; x++) {
      const s = y * f.w + x, d = (y >> 1) * g.w + (x >> 1);
      const ga = g.a[d] > 0 ? g.a[d] : 1;
      const k = Math.min(1, f.a[s]);
      for (let ch = 0; ch < 3; ch++) {
        const mine = f.a[s] > 0 ? f.c[s * 3 + ch] / f.a[s] : 0;
        const up = g.c[d * 3 + ch] / ga;
        f.c[s * 3 + ch] = (mine * k + up * (1 - k));
      }
      f.a[s] = 1;
    }
  }
  const out = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    out[i * 4] = lv[0].c[i * 3]; out[i * 4 + 1] = lv[0].c[i * 3 + 1]; out[i * 4 + 2] = lv[0].c[i * 3 + 2]; out[i * 4 + 3] = 255;
  }
  return out;
}

// 真ん中あたり（横は中央の4割・縦は中央の6割）の深さの中央値
function centerFocus(d: Float32Array, W: number, H: number, mask?: Uint8Array): number {
  const v: number[] = [];
  for (let y = Math.round(H * 0.2); y < H * 0.8; y += 2)
    for (let x = Math.round(W * 0.3); x < W * 0.7; x += 2) if (!mask || mask[y * W + x]) v.push(d[y * W + x]);
  v.sort((a, b) => a - b);
  return v.length ? v[Math.floor(v.length * 0.6)] : 0.5;
}
