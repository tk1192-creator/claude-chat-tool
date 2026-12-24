import { createConversation } from "./conversation.js";
import { readClaudeStream, StreamError } from "./sse.js";

const $ = (id) => document.getElementById(id);
const conversation = createConversation();
let running = null; // 実行中の通信（AbortController）

// ---- 設定 ----
// 保存領域が使えないブラウザ設定でも動くよう、画面の入力欄の値を正とする
const load = (store, key) => { try { return window[store].getItem(key) ?? ""; } catch { return ""; } };
const save = (store, key, value) => { try { window[store].setItem(key, value); } catch { /* 保存できなくても続ける */ } };

function normalizeUrl(value) {
  try {
    const u = new URL(value.trim());
    const ok = (u.protocol === "https:" && u.hostname.endsWith(".workers.dev")) || u.origin === "http://localhost:8787";
    return ok ? u.origin : null;
  } catch { return null; }
}
let settings = { url: normalizeUrl(load("localStorage", "relayUrl")), pass: load("sessionStorage", "passphrase") };
$("url").value = settings.url ?? "";
$("pass").value = settings.pass;

function showSettings(show, message = "") {
  $("settings").hidden = !show;
  $("open-settings").setAttribute("aria-expanded", String(show));
  $("settings-error").textContent = message;
  if (show) {
    $("settings").scrollIntoView({ block: "start" });
    $(settings.url ? "pass" : "url").focus();
  }
}
$("open-settings").addEventListener("click", () => showSettings($("settings").hidden));
$("settings").addEventListener("submit", (e) => {
  e.preventDefault();
  const url = normalizeUrl($("url").value);
  if (!url) return showSettings(true, "URL は https:// で始まり .workers.dev で終わるものを入力してください。");
  settings = { url, pass: $("pass").value };
  save("localStorage", "relayUrl", url);
  save("sessionStorage", "passphrase", settings.pass);
  $("url").value = url;
  showSettings(false);
  $("input").focus();
});

// ---- 表示 ----
// 回答は必ず textContent で入れる（HTML として解釈させない）
function el(tag, className, text = "") {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}
function addMessage(who, text, className) {
  const box = el("article", `msg ${className}`);
  const body = el("div", "text", text);
  box.append(el("div", "who", who), body);
  $("log").append(box);
  $("empty").hidden = true;
  return { box, body };
}
function followScroll(update) {
  const m = document.querySelector("main");
  const atBottom = m.scrollHeight - m.scrollTop - m.clientHeight < 80; // 読み返し中は動かさない
  update();
  if (atBottom) m.scrollTop = m.scrollHeight;
}
function addCopyButton(box, text) {
  const button = el("button", "", "回答をコピー");
  button.type = "button";
  button.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(text); button.textContent = "コピーしました"; }
    catch { button.textContent = "コピーできませんでした"; }
    setTimeout(() => { button.textContent = "回答をコピー"; }, 2000);
  });
  box.append(button);
}
function setRunning(controller) {
  running = controller;
  $("send").hidden = !!controller;
  $("stop").hidden = !controller;
  $("status").textContent = controller ? "考えています…" : "";
}

// ---- 送信 ----
class RelayError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
async function post(messages, signal) {
  let res;
  try {
    res = await fetch(`${settings.url}/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${encodeURIComponent(settings.pass)}` },
      body: JSON.stringify({ model: $("model").value, messages }),
      signal,
    });
  } catch (e) {
    if (signal.aborted) throw e;
    throw new RelayError("network", "中継サーバーに接続できませんでした。ネットワークと、設定の URL を確認してください。");
  }
  if (res.ok) return res;
  const body = await res.json().catch(() => null);
  throw new RelayError(body?.error?.code, body?.error?.message ?? `中継サーバーがエラーを返しました（${res.status}）。`);
}

async function send() {
  const text = $("input").value.trim();
  if (!text || running) return;
  if (!settings.url || !settings.pass) return showSettings(true, "最初に、中継サーバーの URL と合言葉を設定してください。");

  const controller = new AbortController();
  setRunning(controller);
  $("input").value = "";
  const user = addMessage("あなた", text, "user");
  const modelName = $("model").selectedOptions[0].textContent.replace(/（.*/, "");
  const reply = addMessage(`Claude ${modelName}`, "", "assistant");
  user.box.scrollIntoView({ block: "start" });

  let answer = "";
  let problem = "";
  try {
    const res = await post(conversation.begin(text), controller.signal);
    const { stopReason } = await readClaudeStream(res.body, (chunk) => {
      if (running !== controller) return;
      if (!answer) $("status").textContent = "回答しています…";
      answer += chunk;
      followScroll(() => { reply.body.textContent = answer; });
    });
    if (running !== controller) return;
    if (stopReason === "refusal") {
      conversation.rollback();
      problem = "この内容には回答できませんでした。この質問と回答は、次の質問には引き継がれません。";
    } else {
      conversation.commit(answer);
      if (stopReason === "max_tokens") problem = "回答が長さの上限で途切れました。「続けて」と送ると続きを依頼できます。";
      else if (!answer.trim()) problem = "回答が空でした。もう一度送信してください。";
    }
  } catch (e) {
    if (running !== controller) return; // 「新しい会話」で破棄済み
    conversation.rollback();
    if (controller.signal.aborted) problem = "停止しました。";
    else if (e instanceof RelayError || e instanceof StreamError) problem = e.message;
    else { console.error(e); problem = "予期しないエラーが発生しました。"; }
    if (answer) problem += "この質問と途中までの回答は、次の質問には引き継がれません。";
    if (!$("input").value) $("input").value = text; // すぐ再送できるように戻す
    if (e.code === "bad_passphrase") showSettings(true, e.message);
  }
  followScroll(() => {
    if (problem) {
      const p = el("p", "error", problem);
      p.setAttribute("role", "alert");
      reply.box.append(p);
    }
    if (answer) addCopyButton(reply.box, answer);
  });
  setRunning(null);
}

$("composer").addEventListener("submit", (e) => { e.preventDefault(); send(); });
$("input").addEventListener("keydown", (e) => {
  // 日本語変換の確定中（isComposing）は送信しない
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.isComposing) { e.preventDefault(); send(); }
});
$("stop").addEventListener("click", () => running?.abort());
$("new").addEventListener("click", () => {
  const old = running;
  setRunning(null);
  old?.abort();
  conversation.clear();
  $("log").replaceChildren();
  $("empty").hidden = false;
  $("input").focus();
});

if (!settings.url || !settings.pass) showSettings(true);
