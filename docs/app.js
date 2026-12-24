import { cleanForHistory, currentActivity, describe } from "./blocks.js";
import { createConversation, MAX_RESUMES } from "./conversation.js";
import { fileToAttachment, MAX_ATTACHED_BYTES } from "./files.js";
import { createMasker, findSecrets, parseWords, splitLabels } from "./mask.js";
import { renderMarkdown } from "./markdown.js";
import { readClaudeStream, StreamError } from "./sse.js";

const $ = (id) => document.getElementById(id);
const toolBoxes = [...document.querySelectorAll(".tools input[type=checkbox]")];
const conversation = createConversation();
const masker = createMasker(); // 伏せ字の対応表。「新規」を押すか画面を閉じると消える
let checking = false; // 送る前の確認中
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
// 使わない合言葉を残さない。保存していなければ 30 分、「この PC に保存する」なら 7 日
const IDLE_MS = 30 * 60_000;
const KEEP_MS = 7 * 86_400_000;
const unusedFor = (store) => Date.now() - (Number(load(store, "passUsedAt")) || Date.now());
const markUsed = () => { for (const store of ["sessionStorage", "localStorage"]) save(store, "passUsedAt", String(Date.now())); };
if (unusedFor("sessionStorage") > IDLE_MS) forget("sessionStorage", "passphrase");
if (unusedFor("localStorage") > KEEP_MS) for (const store of ["sessionStorage", "localStorage"]) forget(store, "passphrase");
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

let activeAt = Date.now();
if (settings.pass) markUsed();
for (const type of ["pointerdown", "keydown"]) addEventListener(type, () => { expirePass(); activeAt = Date.now(); }, { capture: true });
/** 使っていない時間が長ければ、合言葉を消す。書きかけの文と会話は残す */
function expirePass() {
  if (!settings.pass || running) return;
  const saved = Boolean(load("localStorage", "passphrase"));
  if (Date.now() - activeAt <= (saved ? KEEP_MS : IDLE_MS)) { if (activeAt > Number(load("sessionStorage", "passUsedAt"))) markUsed(); return; }
  settings.pass = "";
  $("pass").value = "";
  $("remember").checked = false;
  for (const store of ["sessionStorage", "localStorage"]) forget(store, "passphrase");
  showSettings(true, `${saved ? "7 日" : "30 分"}以上使っていなかったため、合言葉を消しました。もう一度入れてください。`);
}
setInterval(expirePass, 30_000);
document.addEventListener("visibilitychange", expirePass);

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

// 伏せ字の設定。止めたときだけ "off" を残す
$("mask").checked = load("localStorage", "mask") !== "off";
$("mask").addEventListener("change", () => save("localStorage", "mask", $("mask").checked ? "on" : "off"));
$("words").value = load("localStorage", "maskWords");
$("words").addEventListener("input", () => save("localStorage", "maskWords", $("words").value));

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
  activeAt = Date.now();
  markUsed();
  if ($("remember").checked) save("localStorage", "passphrase", settings.pass);
  else forget("localStorage", "passphrase");
  $("url").value = url;
  showSettings(false);
  $("input").focus();
});

// Claude は今日の日付を知らないため、指示に添える
const MASK_NOTE = "［名称1］［メール1］［電話1］［IP1］のような表記は、利用者が伏せ字にした情報です。中身を推測せず、同じ表記のまま使ってください。";
function systemPrompt() {
  const d = new Date();
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  if (!$("mask").checked) return `${settings.instruction}\n\n今日の日付: ${today}`.trim();
  const { text } = masker.mask(settings.instruction, parseWords($("words").value));
  return `${text}\n\n${MASK_NOTE}\n\n今日の日付: ${today}`.trim();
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

// ---- 送信前の検査と伏せ字 ----
const isTextFile = (a) => a.block.source.media_type === "text/plain";
function maskAll(text, files) {
  const words = parseWords($("words").value);
  const found = new Map();
  const mask = (s) => {
    const r = masker.mask(s, words);
    for (const f of r.found) found.set(f.label, f.original);
    return r.text;
  };
  const masked = {
    text: mask(text),
    files: files.map((a) => {
      const block = { ...a.block };
      if (block.title !== undefined) block.title = mask(block.title);
      if (isTextFile(a)) block.source = { ...block.source, data: mask(block.source.data) };
      return { ...a, block };
    }),
  };
  return { ...masked, found };
}
function secretProblem(text, files) {
  const places = [["質問", text], ["共通の指示", settings.instruction], ...files.filter(isTextFile).map((a) => [a.name, a.block.source.data])];
  for (const [name, body] of places) {
    const [hit] = findSecrets(body);
    if (hit) return `送信を止めました。${name}の ${hit.line} 行目に、${hit.kind}らしい文字があります。消すか書き換えてから送ってください。`;
  }
  return "";
}
function drawPreview({ text, files, found }) {
  $("preview-summary").textContent = found.size ? `${found.size} 種類の情報を伏せ字にしました。回答では元の表記に戻して表示します。` : "伏せ字にした情報はありません。隠したいものが残っていないか確認してください。";
  $("preview-warnings").replaceChildren(...files.filter((a) => !isTextFile(a)).map((a) => el("li", "", `${a.name} の中身は伏せ字にできません。そのまま送られます。`)));
  const parts = [["質問", text], ...files.filter(isTextFile).map((a) => [a.block.title, a.block.source.data])].filter(([, body]) => body);
  $("preview-body").replaceChildren(...parts.flatMap(([name, body]) => {
    const pre = el("pre");
    pre.tabIndex = 0;
    const pieces = splitLabels(body);
    // 数が多すぎると画面が重くなるため、そのときは色を付けない
    if (pieces.length > 4000) pre.textContent = body;
    else pre.append(...pieces.map((p) => (p.label ? el("mark", "", p.text) : p.text)));
    return [el("h3", "", name), pre];
  }));
}
/** 送る内容を返す。やめたときは null */
async function checkBeforeSend(text, files) {
  if (!$("mask").checked) return { text, files };
  const problem = secretProblem(text, files);
  if (problem) { $("notice").textContent = problem; return null; }
  let result = maskAll(text, files);
  if (!result.found.size && !files.length) return result; // 置き換えも添付もなければ、そのまま送る
  drawPreview(result);
  $("preview-word").value = "";
  $("preview-note").textContent = "";
  const dialog = $("preview");
  const add = () => {
    const [word] = parseWords($("preview-word").value);
    if (!word) { $("preview-note").textContent = "2 文字以上の言葉を入れてください。"; return; }
    const words = $("words").value.trimEnd();
    $("words").value = words ? `${words}\n${word}` : word;
    save("localStorage", "maskWords", $("words").value);
    const before = result.found.size;
    result = maskAll(text, files);
    drawPreview(result);
    $("preview-note").textContent = result.found.size > before ? `「${word}」を隠しました。次からも自動で隠します。` : `「${word}」は見つかりませんでした。言葉の一覧には加えました。`;
    $("preview-word").value = "";
  };
  $("preview-add").onclick = add;
  $("preview-word").onkeydown = (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); add(); } };
  $("preview-send").onclick = () => dialog.close("send");
  $("preview-cancel").onclick = () => dialog.close("");
  dialog.returnValue = "";
  dialog.showModal();
  $("preview-send").focus();
  await new Promise((done) => dialog.addEventListener("close", done, { once: true }));
  if (dialog.returnValue === "send") return result;
  $("input").focus();
  return null;
}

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
// 伏せ字を元に戻すのは、画面の文字だけ。リンクの行き先は戻さない（押したときに外へ漏れるため）
function restoreText(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const { nodeValue } = walker.currentNode;
    const restored = masker.unmask(nodeValue);
    if (restored !== nodeValue) walker.currentNode.nodeValue = restored;
  }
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
      if (d.text !== shown) { renderMarkdown(body, d.text); restoreText(body); shown = d.text; }
      if (d.sources.length !== sources.querySelectorAll("li").length) {
        const ol = el("ol");
        for (const s of d.sources) {
          const a = el("a", "", masker.unmask(s.title));
          Object.assign(a, { href: s.url, target: "_blank", rel: "noopener noreferrer", title: s.url });
          const li = el("li");
          li.append(a);
          ol.append(li);
        }
        sources.replaceChildren("参照元", ol);
      }
      details.hidden = d.steps.length === 0;
      steps.replaceChildren(...d.steps.flatMap((s) => [el("div", "", s.label), el("pre", "", masker.unmask(s.detail))]));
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
          try { await navigator.clipboard.writeText(masker.unmask(text)); button.textContent = "コピーしました"; }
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
  if (running || checking || (!text && !attachments.length)) return;
  if (!settings.url || !settings.pass) return showSettings(true, "最初に、中継サーバーの URL と合言葉を設定してください。");
  if (conversation.full) { $("notice").textContent = "会話が長くなりました。「新規」を押して新しい会話を始めてください。"; return; }

  const sentFiles = attachments;
  $("notice").textContent = "";
  checking = true;
  const outgoing = await checkBeforeSend(text, sentFiles).finally(() => { checking = false; });
  if (!outgoing) return;
  const controller = new AbortController();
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
      content: outgoing.files.length ? [...outgoing.files.map((a) => a.block), ...(text ? [{ type: "text", text: outgoing.text }] : [])] : outgoing.text,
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
  activeAt = Date.now(); // 回答を待っていた時間は、使っていない時間に含めない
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
  masker.clear();
  lockTools();
  for (const box of toolBoxes) box.checked = false; // 料金がかかる機能を残さない
  $("log").replaceChildren();
  $("notice").textContent = "";
  $("empty").hidden = false;
  $("input").focus();
});

if (!settings.url || !settings.pass) showSettings(true);
