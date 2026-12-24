// Claude の応答ブロックを、次の送信用と表示用に整える

const isResult = (b) => typeof b.type === "string" && b.type.endsWith("_tool_result");
const isText = (b) => b.type === "text";

/**
 * 次の送信に使える形にする。
 * paused: 結果待ちの呼び出しを残す（pause_turn の再開用）
 * earlier: 同じ回答の中で、先に一時停止した分のブロック
 */
export function cleanForHistory(content, { paused = false, earlier = [] } = {}) {
  const switched = content.findLastIndex((b) => b.type === "fallback"); // 別モデルに切り替わった位置
  const uses = new Set([...earlier, ...content].filter((b) => b.type === "server_tool_use").map((b) => b.id));
  const results = new Set(content.filter(isResult).map((b) => b.tool_use_id));
  return content.filter((b, i) => {
    if (isText(b)) return b.text !== ""; // 空の text は API が受け付けない
    if (isResult(b)) return uses.has(b.tool_use_id);
    if (b.type === "server_tool_use") return results.has(b.id) || (paused && i > switched);
    return switched === -1; // 切り替わった回答では、本文とツールの記録だけを残す
  });
}

const TOOL_LABELS = { web_search: "Web 検索", web_fetch: "Web ページ読取" };
const toolLabel = (name) => TOOL_LABELS[name] ?? "コード実行";
const webUrl = (url) => (/^https?:\/\//i.test(url ?? "") ? url : null);

/** 表示用に、本文・参照元・作業の記録へ分ける */
export function describe(content) {
  let text = "";
  const sources = new Map();
  const steps = [];
  const addSource = (url, title) => { if (webUrl(url) && !sources.has(url)) sources.set(url, { url, title: title || url }); };
  content.forEach((b, i) => {
    if (isText(b)) {
      // 引用があると 1 つの文が複数のブロックに分かれるため、隣同士はそのままつなぐ
      if (text && b.text && !isText(content[i - 1])) text += "\n\n";
      text += b.text;
      for (const c of b.citations ?? []) addSource(c.url, c.title);
    } else if (b.type === "thinking") {
      if (b.thinking) steps.push({ label: "思考", detail: b.thinking });
    } else if (b.type === "server_tool_use") {
      const v = b.input ?? {};
      steps.push({ label: toolLabel(b.name), detail: v.query ?? v.url ?? v.command ?? v.code ?? v.path ?? "" });
    } else if (b.type === "fallback") {
      steps.push({ label: "モデルの切り替え", detail: b.to?.model ?? "" });
    } else if (isResult(b)) {
      const c = b.content ?? {};
      if (c.error_code) steps.push({ label: "失敗", detail: c.error_code });
      else if (b.type === "web_fetch_tool_result") addSource(c.url, c.content?.title);
      else {
        const out = [c.stdout, c.stderr].filter(Boolean).join("\n").trimEnd();
        if (out) steps.push({ label: "実行結果", detail: out });
      }
    }
  });
  return { text, sources: [...sources.values()], steps };
}

/** いま何をしているかの一言 */
export function currentActivity(content) {
  const last = content.at(-1);
  if (!last || last.type === "thinking") return "考えています…";
  if (last.type === "server_tool_use") return `${toolLabel(last.name)}をしています…`;
  return isText(last) ? "回答しています…" : "考えています…";
}
