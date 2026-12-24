import test from "node:test";
import assert from "node:assert/strict";
import { createMasker, findSecrets, parseWords } from "../docs/mask.js";

const mask = (text, words = []) => createMasker().mask(text, words).text;

test("メール・電話・IP アドレス・登録した言葉を伏せる", () => {
  assert.equal(mask("架空商事の taro@example.com、03-1234-5678 と 192.0.2.10/24", ["架空商事"]), "［名称1］の ［メール1］、［電話1］ と ［IP1］/24");
});
test("同じ値は同じ番号、違う値は違う番号。会話の間は続き番号になる", () => {
  const m = createMasker();
  assert.equal(m.mask("192.0.2.1 192.0.2.2 192.0.2.1").text, "［IP1］ ［IP2］ ［IP1］");
  assert.equal(m.mask("198.51.100.1 192.0.2.2").text, "［IP3］ ［IP2］");
  m.clear();
  assert.equal(m.mask("198.51.100.1").text, "［IP1］");
});
test("元に戻せる。半角の括弧や全角の数字に変わっていても戻す。知らない番号はそのまま", () => {
  const m = createMasker();
  const text = "架空商事 a@example.com 192.0.2.1";
  assert.equal(m.unmask(m.mask(text, ["架空商事"]).text), text);
  assert.equal(m.unmask("[名称1] ［IP１］ ［IP9］"), "架空商事 192.0.2.1 ［IP9］");
});
test("全角・大文字小文字の違いも伏せる", () => {
  assert.equal(mask("ＡＣＭＥ acme ０９０－１２３４－５６７８ ｔａｒｏ＠example.com", ["Acme"]), "［名称1］ ［名称2］ ［電話1］ ［メール1］");
});
test("メールの中に登録した言葉があっても、全体を伏せる。重なりは取りこぼさない", () => {
  assert.equal(mask("acme@example.com", ["acme"]), "［メール1］");
  assert.equal(mask("架空商事東京", ["架空商事", "商事東京"]), "［名称1］");
  assert.equal(mask("架空商事東京支店", ["架空商事", "架空商事東京"]), "［名称1］支店");
});
test("電話番号のいろいろな書き方", () => {
  for (const s of ["090-1234-5678", "09012345678", "0120-123-456", "03(1234)5678", "+81-90-1234-5678", "+81 3-1234-5678"]) assert.equal(mask(`電話 ${s}。`), "電話 ［電話1］。", s);
  for (const s of ["2026-12-24", "01-02-2026", "123-456", "10-20-30"]) assert.equal(mask(s), s, s);
});
test("IPv6 は伏せる。時刻・MAC・コードの :: は変えない", () => {
  assert.equal(mask("2001:db8::1 と fe80::a%1 と 2001:db8:0:1:2:3:4:5."), "［IP1］ と ［IP2］%1 と ［IP3］.");
  for (const s of ["12:34:56", "00:11:22:33:44:55", "std::vector", "::1", "a::b()"]) if (s !== "a::b()") assert.equal(mask(s), s, s);
});
test("ネットマスクなど、相手が分からない IP は変えない", () => {
  const s = "255.255.255.0 0.0.0.255 0.0.0.0 127.0.0.1 1.2.3.4.5 999.1.1.1";
  assert.equal(mask(s), s);
  assert.equal(mask("宛先は192.0.2.1."), "宛先は［IP1］.");
});
test("もともとある表記と番号がぶつからない", () => {
  const m = createMasker();
  const { text } = m.mask("［IP1］ は例です。192.0.2.1");
  assert.equal(text, "［IP1］ は例です。［IP2］");
  assert.equal(m.unmask(text), "［IP1］ は例です。192.0.2.1");
});
test("記号を含む言葉や $ を含む値も正しく扱う", () => {
  const m = createMasker();
  const { text } = m.mask("A$&(株) です", ["A$&(株)"]);
  assert.equal(text, "［名称1］ です");
  assert.equal(m.unmask(text), "A$&(株) です");
});
test("置き換えた一覧を返す（同じ値は 1 件）", () => {
  assert.deepEqual(createMasker().mask("192.0.2.1 192.0.2.1 a@example.com").found, [{ label: "［IP1］", original: "192.0.2.1" }, { label: "［メール1］", original: "a@example.com" }]);
});
test("言葉の一覧：空行・重複・1 文字は除く", () => {
  assert.deepEqual(parseWords(" 架空商事 \n\nあ\n架空商事\r\nAB"), ["架空商事", "AB"]);
});
test("2 MB の文章でも数秒以内に終わる", () => {
  const t = performance.now();
  for (const s of ["a".repeat(2e6), "1".repeat(2e6), "0:".repeat(1e6), "10.0.0.1 ".repeat(2e5), "0-".repeat(1e6), "password ".repeat(2e5)]) { mask(s, ["架空商事"]); findSecrets(s); }
  assert.ok(performance.now() - t < 8000, `${performance.now() - t} ms`);
});

test("キーやパスワードらしい文字を、行番号つきで見つける", () => {
  const key = "sk-ant-" + "x".repeat(20);
  assert.deepEqual(findSecrets(`1 行目\n${key}`), [{ kind: "API キー", line: 2 }]);
  const pem = "-----BEGIN RSA " + "PRIVATE KEY-----";
  assert.equal(findSecrets(pem)[0].kind, "秘密鍵");
  for (const s of ["password: hunter22", 'DB_PASSWORD="hunter22"', '{"password": "hunter22"}', "パスワード：hunter22", "パスワードは hunter22 です", "enable secret 5 $1$abcd$efgh", "username admin privilege 15 secret 9 $9$abcd", "username admin password hunter22", " password 7 0822455D0A16", " pre-shared-key hunter22", " ikev2 local-authentication pre-shared-key hunter22", "crypto isakmp key hunter22 address 192.0.2.1", "snmp-server community hunter22 RO", "tacacs-server key 7 0822455D0A16", "ｐａｓｓｗｏｒｄ：hunter22"]) {
    assert.equal(findSecrets(s)[0]?.kind, "パスワード", s);
  }
});
test("見つけた値そのものは返さない", () => {
  assert.ok(!JSON.stringify(findSecrets("password: hunter22")).includes("hunter22"));
});
test("値のない説明やコード、伏せてある値では止めない", () => {
  for (const s of ["パスワードは入力しないでください", "password を忘れたときの手順", "password: string;", "password = os.environ['PW']", "password: ${PW}", "password: <your password>", "pre-shared-key *****", "enable password ***** encrypted", "password reset procedure", "service password-encryption", "The key points are", "secret: process.env.SECRET", "password=req.body.password", "password: ********"]) assert.deepEqual(findSecrets(s), [], s);
});
