# AI エージェント向けの説明書（stereo-motion）

**何をする道具か**：画像1枚から、動画に貼る「立体視の素材」を作ります。左右のペア（平行法／交差法）を、カメラが揺れる・回る動きで出します。
**透明のある PNG/WebP → 背景が透明の WebM（VP9 アルファ）**、背景つきの画像 → MP4。文字・枠・背景は足しません。
`view: "single"` にすると、左右のペアにせず**1枚の絵のまま奥行きでカメラが動く動画**（2.5D）になります。写真の中身は変えずに、本物の写真を短い動画にできます（HP のショートリールなど）。1周分でつなぎ目なくループするので、動画の側でくり返して置きます。
すべて**この PC の中**で動き、画像はどこにも送りません。

## 使い方は3通り（道具の名前・引数・返事は同じ）

**入れ方（1行・Claude Code・Codex・Antigravity に自分で登録する）**：`npx -y github:tashirosmasashis-cell/stereo-motion add`
→ `~/.stereo-motion/app` に置き、見つかった AI に `node <そこ>/mcp/server.mjs` を登録する（もう入っている AI は触らない）。AI を開き直すと道具が出る。新しい版も同じ1行。

| 入口 | 起動 | 呼び方 |
| :-- | :-- | :-- |
| MCP（1行で入れた形） | 上の1行 | 道具 `list_motions`・`make_stereo_video` |
| MCP（Claude Code） | `claude mcp add -s user stereo-motion -- node <repo>/mcp/server.mjs` | 道具 `list_motions`・`make_stereo_video` |
| MCP（Codex） | `~/.codex/config.toml` に `[mcp_servers.stereo-motion]`・`command = "node"`・`args = ["<repo>/mcp/server.mjs"]` | 同じ |
| MCP（Antigravity） | `~/.gemini/config/mcp_config.json` の `mcpServers` に `"stereo-motion": {"command": "node", "args": ["<repo>/mcp/server.mjs"]}` | 同じ |
| HTTP API（この PC だけ） | `npm run api`（`http://127.0.0.1:47232`） | `GET /v1/tools`・`POST /v1/tools/{name}`・`GET /openapi.json` |
| コマンド | `node mcp/cli.mjs --out a.webm 絵.png` | 1枚ずつ |

前提：Node.js 22.12 以上・Chrome（または Edge）・透明のある絵と `view:"single"` のときは `ffmpeg` が PATH にあること（別の場所なら `STEREO_FFMPEG`・`STEREO_CHROME`）。手で置いたときは `npm install` だけ（組み立てた画面 `dist` は倉庫に入っている）。

## make_stereo_video

引数（`images` か `layers` のどちらかが要る。範囲外の値は丸められます）：

| 名前 | 型 | 既定 | 意味 |
| :-- | :-- | :-- | :-- |
| `images` | string[] | — | 絵の**絶対パス**（PNG/JPEG/WebP）。1枚ごとに別ファイル |
| `layers` | {back, person}[] | — | 2枚の層：`back`＝人物を消して後ろを描き足した背景（不透明）・`person`＝切り抜いた人物（透過PNG・同じ構図）。背景と人物に別々の奥行きを付け、人物は足元をそこの背景の奥行きにそろえて置く＝人物のふちに帯や段差が出ない。出る物は MP4 |
| `out_dir` | string | 一時フォルダ | 出力フォルダ（絶対パス）。名前は `<絵>-<motion>.webm` か `.mp4` |
| `motion` | `sway-x`／`sway-y`／`cw`／`ccw`／`still` | `sway-y` | 左右の揺れ・上下の揺れ・時計回り・反時計回り・止める |
| `amount` | 0–10 | 3.5 | 動きの大きさ（絵の幅の％） |
| `period` | 1–30 | 4 | 1周の秒数 |
| `cycles` | 1–60 | 1 | 周回数（長さ＝period×cycles） |
| `seconds` | 1–600 | — | 長さを秒で頼む（近い周回数に丸める） |
| `stereo` | 0–12 | 6 | 左右のずれ（％）。立体の強さ |
| `view` | `parallel`／`cross`／`single` | `parallel` | 平行法／交差法／1枚の絵のまま奥行きで動く（`stereo` は使わない・出る幅は `width` の半分） |
| `width` | 1080／1920／3840 | 1920 | 左右の合計の横幅（高さは絵の縦横比） |
| `pivot` | -1〜1 | -1（自動） | 回る軸の深さ（0＝奥・1＝手前） |
| `fps` | 10–60 | 30 | |
| `prores` | boolean | false | 透明のある絵のとき、ProRes 4444 の `.mov` も並べて書く |

返事（JSON）：`{ "files": [ { image, out, extra[], transparent, width, height, frames, seconds, via } ] }`
`out` が素材のパス、`extra` は `prores:true` のときの `.mov`、`transparent` は透明のある絵だったか。

例（HTTP）：

```bash
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"images":["C:/work/char.png"],"out_dir":"C:/work/out","motion":"cw"}' \
  http://127.0.0.1:47232/v1/tools/make_stereo_video
```

## list_motions

動きの一覧とはじめの設定を返します（引数なし）。

## 動画に置く（Remotion）

```tsx
<OffthreadVideo src={staticFile('char-cw.webm')} transparent muted loop />
```

編集ソフトが WebM のアルファを読めないときは `prores:true` の `.mov`。

## 守ること・つまずき

- 絵のパスは**絶対パス**。Windows は `C:/dir/file.png` の形（Git Bash の `/c/...` は Node で読めない）。
- 初回は奥行きのモデル（約27MB）を取るので時間がかかる。絵1枚あたり約20〜90秒。頼みは**1つずつ順番**に処理される。
- 透明のある絵は、被写体のふちの外が透明であること（切り抜き済み）。背景を消す機能はない（先に切り抜く）。
- HTTP API は `127.0.0.1` だけで待ち、`Origin` 付き・JSON 以外の頼みは断る。インターネットには出さない。
- エラーは `{ "error": "…" }`（HTTP 400）。引数の誤りは `issues` に理由が入る。
