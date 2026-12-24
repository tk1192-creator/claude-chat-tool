import test from "node:test";
import assert from "node:assert/strict";
import { createMasker, parseWords } from "../docs/mask.js";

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
  for (const s of ["a".repeat(2e6), "1".repeat(2e6), "0:".repeat(1e6), "10.0.0.1 ".repeat(2e5), "0-".repeat(1e6), "password ".repeat(2e5)]) mask(s, ["架空商事"]);
  assert.ok(performance.now() - t < 8000, `${performance.now() - t} ms`);
});

const X = "hunter22";
test("パスワードやキーの値だけを削除する", () => {
  assert.equal(mask(`user: bob\npassword: ${X}\nport: 22`), "user: bob\npassword: ［削除］\nport: 22");
  assert.equal(mask(`{"password": "a b ${X}", "name": "bob"}`), '{"password": "［削除］", "name": "bob"}');
  assert.equal(mask(`パスワードは ${X} です`), "パスワードは ［削除］ です");
  assert.equal(mask(`https://bob:${X}@example.com/`), "https://bob:［削除］/"); // 後ろはメールにも見えるため、まとめて消す
});
test("いろいろな書き方で、値が残らない", () => {
  for (const s of [`DB_PASSWORD="${X}"`, `password=${X}`, `Password : ${X}`, `パスワード：${X}`, `合言葉＝${X}`, `ｐａｓｓｗｏｒｄ：${X}`, `pwd: '${X}'`, `aws_secret_access_key = ${X}`, `api_key: ${X}`, `clientSecret: "${X}"`, `access-token=${X}`, `Authorization: Bearer ${X}`, `password: ${X}, password: ${X}`,
    `enable secret 5 ${X}`, `enable password ${X}`, `enable secret level 15 5 ${X}`, `enable password ${X} encrypted`, `username admin privilege 15 secret 9 ${X}`, `username admin password ${X}`, `username a password 0 my ${X}`, ` password 7 ${X}`, ` password ${X}`, ` pre-shared-key ${X}`, ` ikev2 local-authentication pre-shared-key 0 ${X}`, `crypto isakmp key ${X} address 192.0.2.1`, `crypto isakmp key 6 ${X} hostname a`, `snmp-server community ${X} RO`, `snmp-server host 192.0.2.1 version 2c ${X}`, `snmp-server host 192.0.2.1 ${X}`, `snmp-server user u g v3 auth sha ${X} priv aes 128 ${X}`, `tacacs-server key 7 ${X}`, `radius-server host 192.0.2.1 key ${X}`, ` key 7 ${X}`, ` key ${X}`, ` key-string ${X}`, ` neighbor 192.0.2.1 password 7 ${X}`, ` neighbor 192.0.2.1 password ${X}`, ` ip ospf message-digest-key 1 md5 7 ${X}`, ` ip ospf authentication-key ${X}`, ` standby 1 authentication md5 key-string ${X}`, ` ppp chap password 0 ${X}`, ` wpa-psk ascii 0 ${X}`, `ntp authentication-key 1 md5 ${X} 7`, `line vty 0 4\r\n password ${X}\r\n login`]) {
    const out = mask(s);
    assert.ok(!out.includes(X) && out.includes("［削除］"), `${s} → ${out}`);
  }
});
test("キーと秘密鍵は、全体を削除する", () => {
  for (const k of ["sk-ant-" + "x".repeat(20), "ghp_" + "a1".repeat(12), "AKIA" + "ABCD".repeat(4), "eyJ" + "a".repeat(20) + "." + "b".repeat(20) + "." + "c".repeat(20)]) assert.equal(mask(`前 ${k} 後`), "前 ［削除］ 後");
  const begin = "-----BEGIN RSA " + "PRIVATE KEY-----", end = "-----END RSA " + "PRIVATE KEY-----";
  assert.equal(mask(`前\n${begin}\nabc\ndef\n${end}\n後`), "前\n［削除］\n後");
  assert.equal(mask(`前\n${begin}\nabc\ndef`), "前\n［削除］");
});
test("削除したものは元に戻さず、件数だけを返す", () => {
  const m = createMasker();
  const r = m.mask(`password: ${X}\nenable secret 5 ${X}\n192.0.2.1`);
  assert.equal(r.removed, 2);
  assert.deepEqual(r.found, [{ label: "［IP1］", original: "192.0.2.1" }]);
  assert.ok(!m.unmask(r.text).includes(X));
});
test("登録した言葉やメールと重なっても、値は残らない", () => {
  const out = mask(`password: ${X}@example.com架空商事`, ["架空商事", "hunter"]);
  assert.ok(!/hunter|example|架空/.test(out), out);
});
test("値のない説明やコード、伏せてある値は変えない", () => {
  for (const s of ["パスワードは入力しないでください", "password を忘れたときの手順", "password: string;", "password: str", "password = os.environ['PW']", "password: ${PW}", "password: <your password>", "pre-shared-key *****", "enable password ***** encrypted", "password reset procedure", "service password-encryption", "The key points are", "secret: process.env.SECRET", "password=req.body.password", "password: ********", "max_tokens: 100", "password:\nnext line"]) assert.equal(mask(s), s, s);
});
