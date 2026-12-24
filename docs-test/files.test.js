import test from "node:test";
import assert from "node:assert/strict";
import { decodeText, fileToAttachment, toBase64 } from "../docs/files.js";

test("UTF-8 と Shift_JIS を読み分け、BOM を外す", () => {
  assert.equal(decodeText(new TextEncoder().encode("\ufeff日本語")), "日本語");
  assert.equal(decodeText(new Uint8Array([0x93, 0xfa, 0x96, 0x7b])), "日本");
});
test("テキストは名前付きの document になる", async () => {
  const a = await fileToAttachment(new File(["a,b\n1,2"], "表.csv", { type: "text/csv" }));
  assert.deepEqual(a.block, { type: "document", title: "表.csv", source: { type: "text", media_type: "text/plain", data: "a,b\n1,2" } });
  assert.equal(a.bytes, 7);
});
test("PDF は base64 になる", async () => {
  const a = await fileToAttachment(new File(["%PDF-1.7 x"], "a.pdf", { type: "application/pdf" }));
  assert.equal(a.block.source.media_type, "application/pdf");
  assert.equal(Buffer.from(a.block.source.data, "base64").toString(), "%PDF-1.7 x");
});
test("大きなデータも base64 にできる", () => {
  const u = new Uint8Array(300000).fill(200);
  assert.equal(toBase64(u), Buffer.from(u).toString("base64"));
});
test("対応していない形式、空のファイル、中身がバイナリのファイルは断る", async () => {
  await assert.rejects(fileToAttachment(new File(["PK"], "a.xlsx")), /対応していない/);
  await assert.rejects(fileToAttachment(new File([""], "a.txt")), /空/);
  await assert.rejects(fileToAttachment(new File([new Uint8Array([65, 0, 66])], "a.txt")), /読み取れません/);
});
