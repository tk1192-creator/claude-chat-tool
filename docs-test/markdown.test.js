import test from "node:test";
import assert from "node:assert/strict";
import { toHtml } from "../docs/markdown.js";

const html = (s) => toHtml(s).trim();

test("かぎ括弧や句読点に接していても太字になる", () => {
  assert.equal(html("新商品は**「雲パン」**です。"), "<p>新商品は<strong>「雲パン」</strong>です。</p>");
  assert.equal(html("**注意：**必ず確認"), "<p><strong>注意：</strong>必ず確認</p>");
  assert.equal(html("A**（1）**と**（2）**を"), "<p>A<strong>（1）</strong>と<strong>（2）</strong>を</p>");
});
test("太字の中の斜体・コード・リンクも変換する", () => {
  assert.equal(html("**「`a**b` と *c*」**は"), "<p><strong>「<code>a**b</code> と <em>c</em>」</strong>は</p>");
  assert.match(html("**[例](https://example.com)**を"), /<strong><a href="https:\/\/example\.com">例<\/a><\/strong>を/);
});
test("太字でないものは変えない", () => {
  assert.equal(html("`**「x」**`"), "<p><code>**「x」**</code></p>");
  assert.equal(html("a ** b ** c"), "<p>a ** b ** c</p>");
  assert.equal(html("\\*\\*「x」\\*\\*"), "<p>**「x」**</p>");
  assert.equal(html("**閉じていない"), "<p>**閉じていない</p>");
  assert.match(html("```\n**「x」**\n```"), /\*\*「x」\*\*/);
});
test("従来の書き方もそのまま動く", () => {
  assert.equal(html("***両方***"), "<p><em><strong>両方</strong></em></p>");
  assert.equal(html("**a** と **b**"), "<p><strong>a</strong> と <strong>b</strong></p>");
});
test("閉じていない長い文章でも固まらない", () => {
  const t = performance.now();
  toHtml("**あ".repeat(3000) + "`");
  assert.ok(performance.now() - t < 2000);
});
