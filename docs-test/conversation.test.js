import test from "node:test";
import assert from "node:assert/strict";
import { createConversation } from "../docs/conversation.js";

const text = (t) => [{ type: "text", text: t }];
const roles = (r) => r.messages.map((x) => x.role);
const ask = (c, content = "質問", o = {}) => c.begin({ content, system: "指示", tools: [], bytes: 0, ...o });

test("commit すると応答のブロックがそのまま履歴に入る", () => {
  const c = createConversation();
  ask(c, "質問1"); c.commit(text("回答1"), null);
  const r = ask(c, "質問2");
  assert.deepEqual(r.messages, [{ role: "user", content: "質問1" }, { role: "assistant", content: text("回答1") }, { role: "user", content: "質問2" }]);
});
test("rollback した後に再送しても user が連続しない", () => {
  const c = createConversation();
  ask(c); c.rollback();
  assert.deepEqual(roles(ask(c, "再送")), ["user"]);
});
test("空の回答は履歴に残さない", () => {
  const c = createConversation();
  ask(c); c.commit([{ type: "thinking", thinking: "", signature: "s" }], null);
  assert.deepEqual(roles(ask(c)), ["user"]);
});
test("指示は会話の開始時に固定し、新しい会話で変わる", () => {
  const c = createConversation();
  ask(c); c.commit(text("a"), null);
  assert.equal(ask(c, "q", { system: "変更後" }).system, "指示");
  c.clear();
  assert.equal(ask(c, "q", { system: "変更後" }).system, "変更後");
});
test("最初の質問に失敗したら、指示と機能は固定しない", () => {
  const c = createConversation();
  ask(c, "q", { tools: ["web_search"] }); c.rollback();
  assert.deepEqual(c.usedTools, []);
  assert.equal(ask(c, "q", { system: "変更後" }).system, "変更後");
});
test("一度使った機能は外れず、追加はできる", () => {
  const c = createConversation();
  ask(c, "q", { tools: ["web_search"] }); c.commit(text("a"), null);
  assert.deepEqual(ask(c, "q", { tools: ["code_execution"] }).tools, ["web_search", "code_execution"]);
});
test("一時停止した応答は別の発言として残し、container を引き継ぐ", () => {
  const c = createConversation();
  ask(c, "q", { tools: ["web_search"] });
  const wait = [{ type: "server_tool_use", id: "1", name: "web_search", input: {} }];
  const r = c.pause(wait, "cont_1");
  assert.deepEqual(roles(r), ["user", "assistant"]);
  assert.equal(r.container, "cont_1");
  c.commit([{ type: "web_search_tool_result", tool_use_id: "1", content: [] }, ...text("a")], null);
  const next = ask(c);
  assert.deepEqual(roles(next), ["user", "assistant", "assistant", "user"]);
  assert.equal(next.container, "cont_1");
  assert.equal(next.messages[2].content.length, 2);
});
test("失敗した質問の container と添付の量は残らない", () => {
  const c = createConversation();
  ask(c, "q", { tools: ["web_search"], bytes: 500 }); c.pause(text("a"), "cont_x"); c.rollback();
  assert.equal(c.attachedBytes, 0);
  assert.equal(ask(c).container, undefined);
});
test("上限に近づいたら full になり、古い発言は消えない", () => {
  const c = createConversation();
  let n = 0;
  while (!c.full) { ask(c, `q${n++}`); c.commit(text("a"), null); }
  assert.ok(n * 2 + 1 + 5 <= 100 + 2);
  c.clear(); assert.equal(c.full, false);
});
