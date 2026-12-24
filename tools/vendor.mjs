// 整形用ライブラリを docs/vendor に写す（外部の配信元を使わず、版を固定するため）
// 使い方：npm run vendor（ライブラリを更新したときだけ）
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
const list = [
  ["marked", "lib/marked.esm.js", "marked.js", ["LICENSE"]],
  ["dompurify", "dist/purify.es.mjs", "purify.js", ["LICENSE", "LICENSE-MPL"]],
];
const root = new URL("../", import.meta.url);
for (const [name, from, to, licenses] of list) {
  const code = readFileSync(new URL(`node_modules/${name}/${from}`, root), "utf8").replace(/^\/\/# sourceMappingURL=.*$/m, "");
  writeFileSync(new URL(`docs/vendor/${to}`, root), code);
  for (const l of licenses) copyFileSync(new URL(`node_modules/${name}/${l}`, root), new URL(`docs/vendor/${name}.${l}.txt`, root));
}
