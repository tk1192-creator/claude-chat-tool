// 動作確認用の偽の中継サーバー。Claude API には接続せず、課金も発生しない。
// 使い方：npm run mock → http://localhost:8000 を開き、
//   設定の URL に http://localhost:8787、合言葉に任意の文字（「誤り」なら認証エラー）を入れる。
// 質問に次の語を含めると応答が変わる：HTML / 途切れ / 上限 / 拒否 / 混雑 / 長文 / 履歴
import http from "node:http";
import { readFile } from "node:fs/promises";

const docs = new URL("../docs/", import.meta.url);
const types = { html: "text/html", js: "text/javascript", css: "text/css", svg: "image/svg+xml" };
http.createServer(async (req, res) => {
  const name = new URL(req.url, "http://x").pathname.slice(1) || "index.html";
  try {
    if (!/^[\w-]+\.(html|js|css|svg)$/.test(name)) throw new Error("対象外");
    const body = await readFile(new URL(name, docs));
    res.writeHead(200, { "Content-Type": `${types[name.split(".")[1]]}; charset=utf-8`, "Cache-Control": "no-store" }).end(body);
  } catch { res.writeHead(404).end(); }
}).listen(8000, "127.0.0.1", () => console.log("画面：http://localhost:8000"));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
http.createServer(async (req, res) => {
  const cors = { "Access-Control-Allow-Origin": "http://localhost:8000", "Access-Control-Allow-Headers": "authorization, content-type", "Access-Control-Allow-Methods": "POST" };
  if (req.method === "OPTIONS") return res.writeHead(204, cors).end();
  const fail = (status, code, message) => res.writeHead(status, { ...cors, "Content-Type": "application/json" }).end(JSON.stringify({ error: { code, message } }));
  let raw = "";
  req.setEncoding("utf8");
  for await (const c of req) raw += c;
  if (decodeURIComponent(req.headers.authorization ?? "") === "Bearer 誤り") return fail(401, "bad_passphrase", "合言葉が違います。");
  const { messages } = JSON.parse(raw);
  const q = messages.at(-1).content;
  if (q.includes("混雑")) return fail(429, "rate_limited", "短い時間に送りすぎています。1 分ほど待ってください。");

  res.writeHead(200, { ...cors, "Content-Type": "text/event-stream" });
  const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  ev("message_start", { message: { usage: { input_tokens: 10 } } });
  await wait(600);
  const answer = q.includes("HTML") ? '<img src=x onerror="document.title=\'NG\'"><b>太字ではなく文字</b>'
    : q.includes("履歴") ? `受け取った履歴：${messages.map((m) => m.role).join(", ")}`
    : q.includes("長文") ? "これは長い回答の例です。画面の動きを確認します。\n".repeat(60)
    : "これは偽の応答です。日本語と絵文字🎉が正しく表示されます。\n2 行目です。";
  const chars = [...answer];
  for (let i = 0; i < chars.length && !res.destroyed; i += 6) {
    if (q.includes("途切れ") && i > 12) return res.destroy();
    ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: chars.slice(i, i + 6).join("") } });
    await wait(20);
  }
  ev("message_delta", { delta: { stop_reason: q.includes("上限") ? "max_tokens" : q.includes("拒否") ? "refusal" : "end_turn" }, usage: { output_tokens: 20 } });
  ev("message_stop", {});
  res.end();
}).listen(8787, "127.0.0.1", () => console.log("偽の中継：http://localhost:8787"));
