import test from "node:test";
import assert from "node:assert/strict";
import { createConversation, MAX_MESSAGES } from "../docs/conversation.js";

const roles = (m) => m.map((x) => x.role);

test("commit すると user と assistant が交互になる", () => {
  const c = createConversation();
  assert.deepEqual(c.begin("質問1"), [{ role: "user", content: "質問1" }]);
  c.commit("回答1");
  const m = c.begin("質問2");
  assert.deepEqual(roles(m), ["user", "assistant", "user"]);
  assert.equal(m[1].content, "回答1");
});

test("rollback した後に再送しても user が連続しない", () => {
  const c = createConversation();
  c.begin("失敗する質問");
  c.rollback();
  assert.deepEqual(c.begin("再送"), [{ role: "user", content: "再送" }]);
});

test("空の回答は履歴に残さない", () => {
  const c = createConversation();
  c.begin("質問");
  c.commit("  \n");
  assert.deepEqual(roles(c.begin("次")), ["user"]);
});

test("41 件を超える分は古い往復から外し、先頭は user のまま", () => {
  const c = createConversation();
  for (let i = 0; i < 30; i++) { c.begin(`q${i}`); c.commit(`a${i}`); }
  const m = c.begin("最後");
  assert.equal(MAX_MESSAGES, 41);
  assert.equal(m.length, 41);
  assert.equal(m[0].role, "user");
  assert.equal(m[0].content, "q10");
  assert.equal(m.at(-1).content, "最後");
});

test("返した配列を書き換えても履歴は変わらない", () => {
  const c = createConversation();
  c.begin("質問")[0].content = "改変";
  c.commit("回答");
  assert.equal(c.begin("次")[0].content, "質問");
});

test("clear で履歴が空になる", () => {
  const c = createConversation();
  c.begin("質問"); c.commit("回答"); c.clear();
  assert.equal(c.begin("新規").length, 1);
});
