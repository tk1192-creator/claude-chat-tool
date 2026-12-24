import { cleanForHistory, currentActivity, describe } from "./blocks.js";
import { createConversation, MAX_RESUMES } from "./conversation.js";
import { fileToAttachment, MAX_ATTACHED_BYTES } from "./files.js";
import { renderMarkdown } from "./markdown.js";
import { readClaudeStream, StreamError } from "./sse.js";

const $ = (id) => document.getElementById(id);
const toolBoxes = [...document.querySelectorAll(".tools input[type=checkbox]")];
const conversation = createConversation();
let running = null; // 実行中の通信（AbortController）
let attachments = [];

// ---- 設定 ----
// 保存領域が使えないブラウザ設定でも動くようにする
const load = (store, key) => { try { return window[store].getItem(key) ?? ""; } catch { return ""; } };
const save = (store, key, value) => { try { window[store].setItem(key, value); } catch { /* 保存できなくても続ける */ } };
const forget = (store, key) => { try { window[store].removeItem(key); } catch { /* 保存領域が使えない */ } };

function normalizeUrl(value) {
  try {
    const u = new URL(value.trim());
    const ok = (u.protocol === "https:" && u.hostname.endsWith(".workers.dev")) || u.origin === "http://localhost:8787";
    return ok ? u.origin : null;
  } catch { return null; }
}
const savedPass = load("localStorage", "passphrase"); // 「この PC に保存する」を選んだときだけ入る
let settings = {
  url: normalizeUrl(load("localStorage", "relayUrl")),
  pass: load("sessionStorage", "passphrase") || savedPass,
  instruction: load("localStorage", "instruction"),
};
$("url").value = settings.url ?? "";
$("pass").value = settings.pass;
$("remember").checked = Boolean(savedPass);
$("instruction").value = settings.instruction;

// 画面の名前。空なら Claude に戻す
function showName(name) {
  $("title").textContent = document.title = name || "Claude";
}
$("name").value = load("localStorage", "name");
showName($("name").value);
// 合言葉が空でも変えられるよう、「保存」を待たない
$("name").addEventListener("input", () => {
  const name = $("name").value.trim();
  showName(name);
  save("localStorage", "name", name);
});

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
  settings = { url, pass: $("pass").value, instruction: $("instruction").value.trim() };
  save("localStorage", "relayUrl", url);
  save("localStorage", "instruction", settings.instruction);
  save("sessionStorage", "passphrase", settings.pass);
  if ($("remember").checked) save("localStorage", "passphrase", settings.pass);
  else forget("localStorage", "passphrase");
  $("url").value = url;
  showSettings(false);
  $("input").focus();
});

// Claude は今日の日付を知らないため、指示に添える
function systemPrompt() {
  const d = new Date();
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return `${settings.instruction}\n\n今日の日付: ${today}`.trim();
}

// ---- 添付 ----
function showAttachments() {
  $("files").replaceChildren(...attachments.map((a) => {
    const li = el("li", "", `${a.name}（${Math.max(1, Math.round(a.bytes / 1000))} KB）`);
    const x = el("button", "", "×");
    x.type = "button";
    x.setAttribute("aria-label", `${a.name} を外す`);
    x.addEventListener("click", () => { attachments = attachments.filter((b) => b !== a); $("notice").textContent = ""; showAttachments(); });
    li.append(x);
    return li;
  }));
}
async function addFiles(files) {
  const problems = [];
  for (const file of files) {
    try {
      const a = await fileToAttachment(file);
      const total = conversation.attachedBytes + attachments.reduce((n, b) => n + b.bytes, 0) + a.bytes;
      if (total > MAX_ATTACHED_BYTES) throw new Error(`${a.name} を加えると、この会話の添付の上限（合計 2 MB）を超えます。`);
      attachments.push(a);
    } catch (e) { problems.push(e.message); }
  }
  $("notice").textContent = problems.join(" ");
  showAttachments();
}
$("attach").addEventListener("click", () => $("file").click());
$("file").addEventListener("change", async () => { const files = [...$("file").files]; $("file").value = ""; await addFiles(files); });
$("input").addEventListener("paste", (e) => {
  const files = [...e.clipboardData.files];
  // 表計算の貼り付けには画像も付くため、文字があるときは文字を優先する
  if (files.length && !e.clipboardData.getData("text/plain")) { e.preventDefault(); addFiles(files); }
});

// ---- 表示 ----
function el(tag, className, text = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.textContent = text;
  return node;
}
function followScroll(update) {
  const m = document.querySelector("main");
  const atBottom = m.scrollHeight - m.scrollTop - m.clientHeight < 80; // 読み返し中は動かさない
  update();
  if (atBottom) m.scrollTop = m.scrollHeight;
}
function addAnswer(modelName) {
  const box = el("article", "answer");
  const body = el("div", "text");
  const sources = el("div", "sources");
  const details = el("details");
  details.hidden = true;
  details.append(el("summary", "", "思考と作業の記録"));
  const steps = el("div");
  details.append(steps);
  const meta = el("div", "meta", modelName);
  box.append(body, sources, details, meta);
  $("log").append(box);
  let shown = "";
  return {
    show(content) {
      const d = describe(content);
      if (d.text !== shown) { renderMarkdown(body, d.text); shown = d.text; }
      if (d.sources.length !== sources.querySelectorAll("li").length) {
        const ol = el("ol");
        for (const s of d.sources) {
          const a = el("a", "", s.title);
          Object.assign(a, { href: s.url, target: "_blank", rel: "noopener noreferrer", title: s.url });
          const li = el("li");
          li.append(a);
          ol.append(li);
        }
        sources.replaceChildren("参照元", ol);
      }
      details.hidden = d.steps.length === 0;
      steps.replaceChildren(...d.steps.flatMap((s) => [el("div", "", s.label), el("pre", "", s.detail)]));
      return d.text;
    },
    finish(text, problem) {
      if (problem) {
        const p = el("p", "error", problem);
        p.setAttribute("role", "alert");
        body.after(p);
      }
      if (text) {
        const button = el("button", "", "コピー");
        button.type = "button";
        button.addEventListener("click", async () => {
          try { await navigator.clipboard.writeText(text); button.textContent = "コピーしました"; }
          catch { button.textContent = "コピーできませんでした"; }
          setTimeout(() => { button.textContent = "コピー"; }, 2000);
        });
        meta.append(button);
      }
    },
  };
}
function setRunning(controller) {
  running = controller;
  $("send").hidden = !!controller;
  $("stop").hidden = !controller;
  $("status").textContent = controller ? "考えています…" : "";
}
// 会話で一度使った機能は、途中で外すと履歴と食い違うため固定する
function lockTools() {
  for (const box of toolBoxes) {
    const used = conversation.usedTools.includes(box.value);
    if (used) box.checked = true;
    box.disabled = used;
    box.parentElement.title = used ? "この会話で使用中です。外すには「新規」を押してください。" : "";
  }
}

// ---- 送信 ----
class RelayError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
async function post(options, request, signal) {
  let res;
  try {
    res = await fetch(`${settings.url}/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${encodeURIComponent(settings.pass)}` },
      body: JSON.stringify({ ...options, ...request }),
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
  if (running || (!text && !attachments.length)) return;
  if (!settings.url || !settings.pass) return showSettings(true, "最初に、中継サーバーの URL と合言葉を設定してください。");
  if (conversation.full) { $("notice").textContent = "会話が長くなりました。「新規」を押して新しい会話を始めてください。"; return; }

  const controller = new AbortController();
  const sentFiles = attachments;
  const options = { model: $("model").value, effort: document.querySelector("input[name=effort]:checked").value };
  setRunning(controller);
  $("input").value = "";
  $("notice").textContent = "";
  attachments = [];
  showAttachments();
  $("empty").hidden = true;
  const question = el("div", "user", [text, ...sentFiles.map((a) => `［添付: ${a.name}］`)].filter(Boolean).join("\n"));
  $("log").append(question);
  const view = addAnswer($("model").selectedOptions[0].textContent);
  question.scrollIntoView({ block: "start" });

  let earlier = []; // 一時停止するまでに受け取った分
  let current = [];
  let timer = null;
  const draw = () => {
    clearTimeout(timer);
    timer = null;
    let shown = "";
    followScroll(() => { shown = view.show([...earlier, ...current]); });
    return shown;
  };
  let problem = "";
  try {
    let request = conversation.begin({
      content: sentFiles.length ? [...sentFiles.map((a) => a.block), ...(text ? [{ type: "text", text }] : [])] : text,
      system: systemPrompt(),
      tools: toolBoxes.filter((b) => b.checked).map((b) => b.value),
      bytes: sentFiles.reduce((n, a) => n + a.bytes, 0),
    });
    for (let resumes = 0; ; resumes++) {
      const res = await post(options, request, controller.signal);
      const { content, stopReason, container } = await readClaudeStream(res.body, (blocks) => {
        if (running !== controller) return;
        current = blocks;
        $("status").textContent = currentActivity(blocks);
        timer ??= setTimeout(draw, 80); // 描き直しすぎないよう間引く
      });
      if (running !== controller) return;
      current = content;
      if (stopReason === "pause_turn" && resumes < MAX_RESUMES) {
        request = conversation.pause(content, container);
        earlier = [...earlier, ...cleanForHistory(content, { paused: true, earlier })];
        current = [];
        continue;
      }
      if (stopReason === "refusal") {
        conversation.rollback();
        problem = "この内容には回答できませんでした。この質問と回答は、次の質問には引き継がれません。";
        break;
      }
      conversation.commit(content, container);
      if (stopReason === "max_tokens") problem = "回答が長さの上限で途切れました。「続けて」と送ると続きを依頼できます。";
      else if (stopReason === "pause_turn") problem = "作業が長いため途中で止めました。「続けて」と送ると続きを依頼できます。";
      else if (stopReason === "model_context_window_exceeded") problem = "会話が長くなりすぎました。「新規」を押して新しい会話を始めてください。";
      else if (!describe([...earlier, ...current]).text.trim()) problem = "回答が空でした。もう一度送信してください。";
      break;
    }
  } catch (e) {
    if (running !== controller) return; // 「新規」で破棄済み
    conversation.rollback();
    if (controller.signal.aborted) problem = "停止しました。";
    else if (e instanceof RelayError || e instanceof StreamError) problem = e.message;
    else { console.error(e); problem = "予期しないエラーが発生しました。"; }
    if (current.length || earlier.length) problem += "この質問と途中までの回答は、次の質問には引き継がれません。";
    // すぐ再送できるように戻す
    if (!$("input").value) $("input").value = text;
    attachments = [...sentFiles, ...attachments];
    showAttachments();
    if (e.code === "bad_passphrase") showSettings(true, e.message);
  } finally {
    clearTimeout(timer);
  }
  view.finish(draw(), problem);
  lockTools();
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
  lockTools();
  for (const box of toolBoxes) box.checked = false; // 料金がかかる機能を残さない
  $("log").replaceChildren();
  $("notice").textContent = "";
  $("empty").hidden = false;
  $("input").focus();
});

if (!settings.url || !settings.pass) showSettings(true);
