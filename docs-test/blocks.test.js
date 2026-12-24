import test from "node:test";
import assert from "node:assert/strict";
import { cleanForHistory, describe } from "../docs/blocks.js";

const use = (id, name = "web_search", input = { query: "天気" }) => ({ type: "server_tool_use", id, name, input });
const result = (id) => ({ type: "web_search_tool_result", tool_use_id: id, content: [{ type: "web_search_result", title: "天気予報", url: "https://example.com/a" }] });
const think = (s) => ({ type: "thinking", thinking: s, signature: "sig" });
const text = (t, citations) => ({ type: "text", text: t, ...(citations ? { citations } : {}) });

test("通常の応答はそのまま残す", () => {
  const c = [think("考え"), use("1"), result("1"), text("晴れ")];
  assert.deepEqual(cleanForHistory(c), c);
});
test("空の text と、結果のないツール呼び出しは外す", () => {
  assert.deepEqual(cleanForHistory([text(""), text("a"), use("1")]), [text("a")]);
});
test("一時停止の応答では、結果待ちの呼び出しを残す", () => {
  assert.deepEqual(cleanForHistory([use("1")], { paused: true }), [use("1")]);
});
test("前の一時停止分の呼び出しに対する結果は残し、相手のない結果は外す", () => {
  assert.deepEqual(cleanForHistory([result("1"), result("9"), text("a")], { earlier: [use("1")] }), [result("1"), text("a")]);
});
test("別モデルに切り替わった応答は、思考と切り替えの印を外す", () => {
  const c = [think("前"), text("途中"), use("x"), { type: "fallback", from: {}, to: {} }, think("後"), use("1"), result("1"), text("続き")];
  assert.deepEqual(cleanForHistory(c), [text("途中"), use("1"), result("1"), text("続き")]);
});
test("隣り合う text はつなげ、ツールをはさむ text は段落を分ける", () => {
  assert.equal(describe([text("調べます。"), use("1"), result("1"), text("答えは"), text("晴れです。")]).text, "調べます。\n\n答えは晴れです。");
});
test("参照元は http(s) だけを重複なしで返す", () => {
  const cite = (url, title) => ({ type: "web_search_result_location", url, title, cited_text: "x" });
  const { sources } = describe([text("a", [cite("https://example.com/a", "A"), cite("https://example.com/a", "A"), cite("javascript:alert(1)", "悪")]),
    { type: "web_fetch_tool_result", tool_use_id: "2", content: { type: "web_fetch_result", url: "https://example.com/b", content: { title: "B" } } }]);
  assert.deepEqual(sources, [{ url: "https://example.com/a", title: "A" }, { url: "https://example.com/b", title: "B" }]);
});
test("記録に思考、検索語、実行したコードと結果、失敗が入る", () => {
  const { steps } = describe([think("考え"), think(""), use("1"), use("2", "bash_code_execution", { command: "echo 1" }),
    { type: "bash_code_execution_tool_result", tool_use_id: "2", content: { type: "bash_code_execution_result", stdout: "1\n", stderr: "", return_code: 0 } },
    { type: "web_search_tool_result", tool_use_id: "1", content: { type: "web_search_tool_result_error", error_code: "unavailable" } }]);
  assert.deepEqual(steps, [
    { label: "思考", detail: "考え" }, { label: "Web 検索", detail: "天気" }, { label: "コード実行", detail: "echo 1" },
    { label: "実行結果", detail: "1" }, { label: "失敗", detail: "unavailable" }]);
});
