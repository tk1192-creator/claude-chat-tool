import test from "node:test";
import assert from "node:assert/strict";
import { findSecrets } from "./check-secrets.mjs";

// 検出対象の値をそのまま書くと、このファイル自体が点検に引っかかるため組み立てる
const at = "@";
const kinds = (t) => findSecrets(t).map((x) => x.kind);

test("API キーを行番号つきで見つける", () => {
  const key = ["sk", "ant", "api03-" + "a".repeat(20)].join("-");
  assert.deepEqual(findSecrets(`1 行目\nkey=${key}`), [{ line: 2, kind: "APIキー" }]);
});
test("メールアドレスを見つけ、noreply と example は除く", () => {
  assert.deepEqual(kinds(`taro${at}gmail.com`), ["メールアドレス"]);
  assert.deepEqual(kinds(`1+x${at}users.noreply.github.com noreply${at}anthropic.com a${at}example.com`), []);
});
test("実際の中継の URL を見つけ、説明用の表記は除く", () => {
  assert.deepEqual(kinds("https://relay.taro." + "workers.dev/chat"), ["中継のURL"]);
  assert.deepEqual(kinds("https://*.workers.dev と https://claude-chat-relay.example.workers.dev"), []);
});
test("利用者フォルダのパスを見つける", () => {
  assert.deepEqual(kinds("C:\\Users\\" + "taro\\dev"), ["利用者フォルダ"]);
});
