// 動作確認用の偽の中継サーバー。Claude API には接続せず、課金も発生しない。
// 使い方：npm run mock → http://localhost:8000 を開き、
//   設定の URL に http://localhost:8787、合言葉に任意の文字（「誤り」なら認証エラー）を入れる。
// 質問に次の語を含めると応答が変わる：HTML / 整形 / 検索 / おうむ返し / 途切れ / 上限 / 拒否 / 混雑 / 長文 / 履歴
import http from "node:http";
import { readFile } from "node:fs/promises";
import { parseChatRequest } from "../worker/src/validate.js";

const docs = new URL("../docs/", import.meta.url);
const types = { html: "text/html", js: "text/javascript", css: "text/css", svg: "image/svg+xml" };
http.createServer(async (req, res) => {
  const name = new URL(req.url, "http://x").pathname.slice(1) || "index.html";
  try {
    if (!/^(vendor\/)?[\w-]+\.(html|js|css|svg)$/.test(name)) throw new Error("対象外");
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
  let request;
  try { request = parseChatRequest(raw); } catch (e) { return fail(e.status ?? 500, e.code, e.message); } // 本物の中継と同じ検査
  const { messages } = request;
  const lastUser = messages.findLast((m) => m.role === "user").content;
  const q = typeof lastUser === "string" ? lastUser : lastUser.map((b) => b.text ?? "").join("");
  if (q.includes("混雑")) return fail(429, "rate_limited", "短い時間に送りすぎています。1 分ほど待ってください。");

  res.writeHead(200, { ...cors, "Content-Type": "text/event-stream" });
  const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  let index = 0;
  const block = async (start, deltas = []) => {
    ev("content_block_start", { index, content_block: start });
    for (const delta of deltas) { if (res.destroyed) return; ev("content_block_delta", { index, delta }); await wait(20); }
    ev("content_block_stop", { index: index++ });
  };
  const end = (stop_reason) => {
    ev("message_delta", { delta: { stop_reason, container: request.tools.length ? { id: "container_mock", expires_at: "2027-01-01T00:00:00Z" } : null }, usage: { output_tokens: 20 } });
    ev("message_stop", {});
    res.end();
  };
  const pieces = (s) => [...s].reduce((out, c, i) => { if (i % 6 === 0) out.push(""); out[out.length - 1] += c; return out; }, []);
  const say = (s) => block({ type: "text", text: "" }, pieces(s).map((text) => ({ type: "text_delta", text })));
  ev("message_start", { message: { usage: { input_tokens: 10 }, container: null } });
  await wait(300);

  // 検索：1 回目は一時停止し、続きの要求で回答する
  if (q.includes("検索") && messages.at(-1).role === "user") {
    await block({ type: "thinking", thinking: "", signature: "" }, [{ type: "thinking_delta", thinking: "最新の情報が必要なので検索します。" }, { type: "signature_delta", signature: "mock" }]);
    await say("調べます。");
    await block({ type: "server_tool_use", id: "srvtoolu_1", name: "web_search", input: {} }, [{ type: "input_json_delta", partial_json: '{"query":"架空の' }, { type: "input_json_delta", partial_json: 'ニュース"}' }]);
    return end("pause_turn");
  }
  if (messages.at(-1).role === "assistant") {
    await block({ type: "web_search_tool_result", tool_use_id: "srvtoolu_1", content: [{ type: "web_search_result", title: "架空の記事", url: "https://example.com/news", encrypted_content: "mock" }] });
    await say("検索の結果、");
    await block({ type: "text", text: "", citations: [] }, [{ type: "text_delta", text: "**架空の記事**が見つかりました。" }, { type: "citations_delta", citation: { type: "web_search_result_location", title: "架空の記事", url: "https://example.com/news", cited_text: "例", encrypted_index: "mock" } }]);
    return end("end_turn");
  }
  if (q.includes("途切れ")) {
    ev("content_block_start", { index, content_block: { type: "text", text: "" } });
    ev("content_block_delta", { index, delta: { type: "text_delta", text: "途中までの回答" } });
    await wait(100);
    return res.destroy();
  }
  await say(q.includes("HTML") ? '<img src=x onerror="document.title=\'NG\'"><b>生のHTML</b> [悪いリンク](javascript:alert(1)) <a href="https://example.com" style="color:red" onclick="document.title=\'NG\'">外部</a>'
    : q.includes("整形") ? "## 見出し\n\n1. **太字**の項目\n2. `code` の項目\n\n| 製品 | 数量 |\n|---|---:|\n| 架空A | 10 |\n| 架空B | 25 |\n\n```python\nprint('こんにちは')\n```\n\n> 引用です。\n\n新商品は**「雲パン」**です。"
    : q.includes("おうむ返し") ? `${q}\n\n[リンク](https://example.com/?q=${/［[^］]+］/.exec(q)?.[0] ?? ""})\n\n\`\`\`\n${typeof lastUser === "string" ? "" : lastUser.map((b) => b.source?.media_type === "text/plain" ? `${b.title}\n${b.source.data}` : "").join("\n")}\n\`\`\``
    : q.includes("履歴") ? "受け取った内容：\n```\n" + JSON.stringify({ model: request.model, effort: request.effort, system: request.system, tools: request.tools, container: request.container ?? null, messages: messages.map((m) => `${m.role}:${typeof m.content === "string" ? "text" : m.content.map((b) => b.type).join("+")}`) }) + "\n```"
    : q.includes("長文") ? "これは長い回答の例です。画面の動きを確認します。\n".repeat(60)
    : "これは偽の応答です。日本語と絵文字🎉が正しく表示されます。\n2 行目です。");
  end(q.includes("上限") ? "max_tokens" : q.includes("拒否") ? "refusal" : "end_turn");
}).listen(8787, "127.0.0.1", () => console.log("偽の中継：http://localhost:8787"));
