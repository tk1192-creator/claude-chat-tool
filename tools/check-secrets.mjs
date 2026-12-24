// 公開前の点検：キー・メールアドレスなどが、git の管理対象とコミット情報に混ざっていないか調べる
// 使い方：npm run check-secrets（見つかったら終了コード 1）
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const RULES = [
  { kind: "APIキー", re: /sk-ant-[A-Za-z0-9_-]{10,}/g },
  {
    kind: "メールアドレス",
    re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g,
    ok: (s) => /@users\.noreply\.github\.com$|^noreply@|@example\.(com|org)$/i.test(s),
  },
  {
    kind: "中継のURL",
    re: /[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.workers\.dev/g,
    ok: (s) => /(^|\.)example\.workers\.dev$/.test(s),
  },
  { kind: "利用者フォルダ", re: /[A-Za-z]:[\\/]Users[\\/][A-Za-z0-9._-]+/g },
];

export function findSecrets(text) {
  return text.split(/\r?\n/).flatMap((body, i) =>
    RULES.flatMap(({ kind, re, ok }) =>
      (body.match(re) ?? []).filter((s) => !ok?.(s)).map(() => ({ line: i + 1, kind }))));
}

function main() {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 });
  const files = git("ls-files", "-z").split("\0").filter(Boolean);
  // 見つけた値そのものは表示しない（画面やログに残さないため）
  const hits = files.flatMap((f) => findSecrets(readFileSync(f, "utf8")).map((h) => `${f}:${h.line} ${h.kind}`));
  hits.push(...findSecrets(files.join("\n")).map((h) => `ファイル名 ${h.kind}`));
  // 後から消しても履歴には残るため、過去のコミットの差分・説明文・作成者も調べる
  hits.push(...findSecrets(git("log", "--all", "-p", "--format=%H%n%an <%ae>%n%cn <%ce>%n%B")).map((h) => `コミット履歴の ${h.line} 行目 ${h.kind}`));
  if (hits.length) {
    console.error(`公開してはいけない可能性のある情報が ${hits.length} 件あります。\n${hits.join("\n")}`);
    process.exitCode = 1;
  } else console.log(`点検しました。${files.length} ファイルとコミット履歴に問題はありません。`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
