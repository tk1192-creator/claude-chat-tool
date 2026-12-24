# Claude チャット

GitHub Pages の画面から Claude を使うためのツールです。API キーは中継サーバー（Cloudflare Workers）だけが持ち、ブラウザや GitHub には置きません。

画面（GitHub Pages）→ 中継サーバー（合言葉と回数を確認）→ Claude API

## 注意
- API の料金は、Claude の月額プランとは別の従量課金です。
- お客様の情報、個人情報、パスワードは入力しないでください。
- 会話と添付は GitHub にも中継サーバーにも保存しません。ただし内容は Anthropic に送られ、Opus 5.6 では 30 日間保持されます。
- Web 検索と Web ページ読取を使うと、入力した内容の一部が検索語や URL として外部に送られることがあります。
- 送信は、同じ回線から 1 分に 10 回までです。数えるために、送信した時刻だけを中継サーバーに短時間（1〜2 分ほど）記録します。費用の総額は制限しないので、歯止めとして Claude Console の利用上限を設定してください。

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
3. 話題を変えるときは「新規」を押します。会話が長いほど、1 回の料金が増えます。

URL は端末のブラウザに残り、合言葉はタブを閉じると消えます。「合言葉をこの PC に保存する」を選ぶと、合言葉も残ります。

- 保存した合言葉は暗号化されません。共用の PC では使わないでください。
- 同じ `github.io` のアドレスで公開しているほかのページからも、読み取れる場所に保存されます。
- 消すときは、チェックを外して「保存」を押します。

## 使える機能
| 機能 | 使い方 | 追加料金（トークン代とは別） |
|---|---|---|
| モデル、思考の深さ | 画面の上で選ぶ | なし |
| 添付 | 「添付」を押す、または画像を貼り付ける。画像、PDF、テキストに対応。会話の合計で 2 MB まで | なし |
| Web検索 | チェックを入れて質問する | 1,000 回で $10 |
| Webページ読取 | チェックを入れて、質問に URL を書く | なし |
| コード実行 | チェックを入れて、計算や集計を頼む | Web の機能と併用時は無料。単独では月 1,550 時間まで無料 |
| 共通の指示 | 「設定」に書いておくと、新しい会話のたびに適用される | なし |

- 料金は 2026 年 12 月時点です。最新は公式の料金ページで確認してください。
- 会話で一度使った機能は、「新規」を押すまで外せません。
- 添付した内容は、会話が続くあいだ毎回送られます。用が済んだら「新規」で始めると料金を抑えられます。
- コード実行で作られたファイルは、ダウンロードできません。

## 困ったとき
| 表示・状況 | 確認すること |
|---|---|
| 中継サーバーに接続できない | 設定の URL、`ALLOWED_ORIGIN` が画面の URL と一致しているか |
| 内容を受け付けない | 機能のチェックを外すか、添付を減らして「新規」から試す。Claude Console で Web 検索が無効になっていないか |
| 添付のある質問だけ失敗する | 中継の処理時間の上限を超えた可能性がある。添付を小さくする |
| 合言葉が違う | `APP_PASSPHRASE` と同じ文字か |
| キーが漏れたかもしれない | Claude Console でそのキーをすぐ無効にし、新しいキーを `wrangler secret put` で登録する |
| 合言葉が漏れたかもしれない | `APP_PASSPHRASE` を登録し直す |
| すぐに止めたい | `npx wrangler delete --config worker/wrangler.jsonc`、または Console でキーを無効にする |

## 構成
| 場所 | 内容 |
|---|---|
| `docs/` | 公開する画面（`docs/vendor/` は marked と DOMPurify。更新は `npm run vendor`） |
| `worker/` | 中継サーバー |
| `tools/` | 偽の中継サーバー、公開前の点検 |
