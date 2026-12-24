# Claude チャット

GitHub Pages の画面から Claude を使うためのツールです。API キーは中継サーバー（Cloudflare Workers）だけが持ち、ブラウザや GitHub には置きません。

画面（GitHub Pages）→ 中継サーバー（合言葉と回数を確認）→ Claude API

## 注意
- API の料金は、Claude の月額プランとは別の従量課金です。
- お客様の情報、個人情報、パスワードは入力しないでください。
- 会話は GitHub にも中継サーバーにも保存しません。ただし内容は Anthropic に送られ、Opus 5.6 では 30 日間保持されます。
- 回数制限（1 分に約 10 回）は概算です。費用の歯止めには、Claude Console の利用上限を設定してください。

## 用意するもの
- Node.js 22.19 以上
- Cloudflare のアカウント
- このツール専用の Claude API キー（Claude Console で作成）
  - 対象を 1 つのワークスペースに限定する
  - 有効期限を付ける（後から変更できません）
  - 利用上限を設定する

## 手元で試す（課金なし）
```
npm ci
npm test
npm run mock
```
http://localhost:8000 を開き、設定の URL に `http://localhost:8787`、合言葉に好きな文字を入れます。実際の Claude には接続しません。

## 公開の手順

### 1. 中継サーバー
```
npx wrangler login
npx wrangler secret put ANTHROPIC_API_KEY --config worker/wrangler.jsonc
npx wrangler secret put APP_PASSPHRASE --config worker/wrangler.jsonc
npx wrangler secret put ALLOWED_ORIGIN --config worker/wrangler.jsonc
npx wrangler deploy --config worker/wrangler.jsonc
```
| 名前 | 入れる値 |
|---|---|
| `ANTHROPIC_API_KEY` | 専用の API キー |
| `APP_PASSPHRASE` | 16 文字以上の、推測されにくい合言葉 |
| `ALLOWED_ORIGIN` | `https://<GitHub のアカウント名>.github.io`（末尾に `/` やリポジトリ名を付けない） |

値は、コマンドの実行後に聞かれたら入力します。コマンドの中やファイルには書かないでください。
最後に表示される `https://….workers.dev` の URL を、次の「使い方」で使います。

### 2. 画面
1. `npm run check-secrets` を実行し、問題がないことを確かめてから push します。
2. リポジトリの Settings → Pages で、Branch を `main`、フォルダを `/docs` にして保存します。

## 使い方
1. 公開された画面を開き、「設定」に中継サーバーの URL と合言葉を入れます。
2. 質問を入力し、「送信」または Ctrl+Enter で送ります。
3. 話題を変えるときは「新しい会話」を押します。会話が長いほど、1 回の料金が増えます。

URL は端末のブラウザに残り、合言葉はタブを閉じると消えます。

## 困ったとき
| 表示・状況 | 確認すること |
|---|---|
| 中継サーバーに接続できない | 設定の URL、`ALLOWED_ORIGIN` が画面の URL と一致しているか |
| 合言葉が違う | `APP_PASSPHRASE` と同じ文字か |
| キーが漏れたかもしれない | Claude Console でそのキーをすぐ無効にし、新しいキーを `wrangler secret put` で登録する |
| 合言葉が漏れたかもしれない | `APP_PASSPHRASE` を登録し直す |
| すぐに止めたい | `npx wrangler delete --config worker/wrangler.jsonc`、または Console でキーを無効にする |

## 構成
| 場所 | 内容 |
|---|---|
| `docs/` | 公開する画面 |
| `worker/` | 中継サーバー |
| `tools/` | 偽の中継サーバー、公開前の点検 |
