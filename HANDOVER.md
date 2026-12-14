# 立体視 の HANDOVER

## ⚡ いま
> ▶ **次の一手（2026-12-14 19:00）**：「背景と人物の2枚の層」を原さんが正式に採用（「新しい立体視政策を正式に採用します。HPのMCPなども全部更新しといて」）＝版 1.2.0 を GitHub（Pages）に出し、個人サイトの /stereo の説明とよくある質問も直した。視力回復の動画は `zakkuri-learning-studio/scripts/layers.mjs`（Nano Banana 3 で分ける）→ `four.mjs take` が使う。HEADSHOT（12/22 21:00）は新しい動画に差し替え済み（TikTok の一覧で1件だけと確かめた・2026-12-14 22:15）。You&合図（12/17 12:00）は12枚のうち 04・08・09・10・11 の5枚が Flow の今日の枠切れで分けられていない＝枠が戻ったら `zakkuri: node scripts/four.mjs take "<回>"`（残りだけ頼む）→ `render <回> eye` → `mix <回>` → コマを見る → `four-ch: node four.mjs replace eye 2026-12-11-You&合図`。立体の強さは今までと同じ 6。

## 工程表
（DB にあります。PC：npm run todo:book -- 立体視 ／ 雫：select todo_book('zunda','立体視')）

## これは何か
立体視ムービーメーカー＝1枚の絵から、奥行きでカメラだけが動く立体視の動画（左右のペア、または1枚のまま）を作る道具。動画を作る人が素材（透過 WebM）を作る場所で、文字や枠は入れない。オープンソースで公開していて、処理は使う人の PC で動く（原さんのサーバーに負荷をかけない）。

## 設計
- **奥行き**＝Depth Anything V2 Small（版を固定・`src/depth.ts`）→ ガイド付きフィルタ・手前を太らせる・手前を取り除いて背景で埋めた絵 → WebGL で光線をたどる（崖に当たったら背景の絵から引く）。
- **いつも永久ループ**（2026-10-26 原さん「必ず永久ループになるようにしか作成できないように」）：長さ＝1周の秒数（整数のコマに丸める）×周回数。描くのは 0〜N-1 コマ（N コマ目＝0 コマ目は描かない＝最後と最初が同じ絵で2コマになる凡ミスを防ぐ）。
- **動画素材を作る場所**（2026-11-05 作り直し）：残り秒数・下の文・縦の枠・絵の切り替え・回る軸は外した。出す形＝左右のペアをぴったり切った大きさ（横 1080／1920／3840）。透過 PNG は透明のまま立体視（動いても被写体が切れない外側の余白・ふちの縁取りなし）→ 透過 WebM（VP9 アルファ）・`prores:true` で .mov。
- **背景と人物の2枚の層**（`layers:[{back, person}]`・画面の「背景と人物を別に入れる」・2026-12-14 原さん「背景と人物をそれぞれ分けて深度レイヤーをつくって、人物は完全に切り抜いて、背景と人物との間の変な段差をなくしてほしい」）＝背景は背景だけで奥行きを推し量る・人物は「背景に重ねた絵」の奥行きから凹凸だけ取り（幅 0.1）、足元（人物のいちばん下の帯）をそこの背景の奥行き＋0.02 に置く・人物の奥行きは人物の外まで途切れずに伸ばす（ふちに崖を作らない）→ 背景を描いてから人物を同じずれで重ねる（`uFront`・ふちの半透明はそのまま）。分ける側（Nano Banana 3）はこの倉庫に入れない＝公開の道具は2枚を受け取るだけ。
- **1枚の絵のまま**（`view:"single"`・2026-11-07）＝ペアにせず1枚の絵で奥行きのカメラの動き（Spotlight のショートリールで使った）。
- **MCP と API は同じ道具**：定義は `mcp/tools.mjs` の1か所 → MCP（`server.mjs`）と HTTP API（`api.mjs`）。
- **1行で入れる**：`npx -y github:tashirosmasashis-cell/stereo-motion add`＝その PC の Claude Code・Codex・Antigravity に登録（2回目は「もう入っています」）。

## 仕様
- **コード**：`C:\dev\ずんだ工房\工房\動画\stereo-motion`（GitHub 公開 `tashirosmasashis-cell/stereo-motion`・main に push で GitHub Pages へ自動）。使う所＝https://tashirosmasashis-cell.github.io/stereo-motion/ ・個人サイト https://zunda.tsutsumicommunity.org/stereo/ （埋め込み）。
- **AI の口**：MCP `stereo-motion`（`make_stereo_video`・`list_motions`）・HTTP API `127.0.0.1:47232`（`/v1/tools`・`/openapi.json`・Origin 付き・JSON 以外は断る）。説明書＝`docs/`。
- **組み立て**：組み立てた画面 `dist` を倉庫に入れている（画面を直したら `npm run build:page` してから保存）。transformers.js と Mediabunny は devDependencies。
- **要る物**：Node.js 22.12 以上（puppeteer-core の条件）・ffmpeg（無ければコマを作る前に入れ方を返す）。
- **試験**：`npm run check:loop -- 絵.png`（コマ数・N コマ目＝0 コマ目・最後→最初の差）。

## 決まりと落とし穴
- 文字や枠を入れない（素材を作る場所）。
- Chrome の VideoEncoder は `alpha:'keep'` に対応していない＝画面から透過 WebM は作れない（AI の口の ffmpeg で作る）。
- 本物の iPhone で絵の下ごしらえと書き出しが通るかは確かめていない（Windows の WebKit には OffscreenCanvas と録画の部品が無い・本物の Safari は iOS 16.4 から両方ある）。
- 録画で書き出す古いブラウザではコマ数がぴったりにならないことがある。
- ふちの半透明の帯と引き伸ばしの毛は、半透明を閾値で消す＋ふちの奥行きをなだらかにして抑えた。合成の楕円は硬い縁でギザつく＝本物の切り抜きでは未確認。
- 頼むたびにはじめの設定から組み直す（前の依頼の設定が残る不具合を直した）。
- 台本の名前を `build`／`prepare` にすると、`npx … add` の初回に npm が開発用の道具まで入れて遅くなる＝組み立ては `build:page`（覚え書き stereo-motion-is-video-material-maker から移した・2026-11-25）。
- MCP は `.claude/root/mcp.json` の x-agents で澪・雫・泉の3人に入る（two-pc/sync.mjs）。直したら MCP は Claude Code の再起動で入れ替わる。HP のページも開いた人のブラウザで動く（HP の住所に MCP の入口を置く形ではない）。手順は /zakkuri の「立体視の素材」。
- 原さんの言葉（2026-11-05）：「いらない機能は排除・立体視の動画（透過）を素材として追加できる便利なツール」「こんなものはいらない」（カウンター・下の文・縦枠・絵の切り替え）・作った素材が動画制作の材料になる（「認知が増える」）。

## 人と置き場
- 決めるのは原さん。作るのは澪。使うのは動画を作る人（原さんの動画・ほかの AI）。
- コード＝`C:\dev\ずんだ工房\工房\動画\stereo-motion`。見本の絵＝ざっくりラーニング ep005 の場面5（原さんの TensorArt の絵）。
- 古い経緯＝`.handover/CHANGELOG.md` と git の履歴（元にした現在地の写しは 2026-11-23 の段8 で消した・中身は git の履歴で読める）。
