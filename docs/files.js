// 添付ファイルを、Claude API に送る形へ変える

export const MAX_ATTACHED_BYTES = 2_000_000; // 会話の合計。中継の無料枠の処理時間（10 ミリ秒）に収めるため
const MAX_IMAGE_EDGE = 2000;
const TEXT_EXT = /\.(txt|md|csv|tsv|json|jsonl|xml|ya?ml|log|cfg|conf|ini|html?|css|js|mjs|ts|py|ps1|sh|bat|sql|java|c|cpp|h|go|rs|rb|php)$/i;

export function toBase64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** UTF-8 として読めなければ Shift_JIS とみなす */
export function decodeText(bytes) {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { return new TextDecoder("shift_jis").decode(bytes); }
}

// 描き直して縮小する。撮影場所などの付加情報もここで消える
async function shrinkImage(file) {
  let bitmap;
  try { bitmap = await createImageBitmap(file); }
  catch { throw new Error(`${file.name} を画像として読み取れませんでした。JPEG か PNG に変換してください。`); }
  const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff"; // 透明な部分は白にする
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const encode = (type, q) => new Promise((r) => canvas.toBlob(r, type, q));
  // 画面の画像は文字がにじまない PNG を優先し、大きければ JPEG にする
  const png = file.type === "image/png" ? await encode("image/png") : null;
  const blob = png && png.size <= 600_000 ? png : await encode("image/jpeg", 0.85);
  return { bytes: new Uint8Array(await blob.arrayBuffer()), type: blob.type };
}

/** @returns {Promise<{name: string, bytes: number, block: object}>} */
export async function fileToAttachment(file) {
  const name = file.name || "貼り付けた画像";
  if (!file.size) throw new Error(`${name} は空のファイルです。`);
  if (file.type.startsWith("image/") && file.type !== "image/svg+xml") {
    const { bytes, type } = await shrinkImage(file);
    return { name, bytes: bytes.length, block: { type: "image", source: { type: "base64", media_type: type, data: toBase64(bytes) } } };
  }
  const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(name);
  if (!isPdf && !file.type.startsWith("text/") && !TEXT_EXT.test(name)) {
    throw new Error(`${name} は対応していない形式です。画像、PDF、テキストを選んでください。`);
  }
  if (file.size > MAX_ATTACHED_BYTES) throw new Error(`${name} が大きすぎます（上限 2 MB）。`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (isPdf) {
    return { name, bytes: bytes.length, block: { type: "document", title: name, source: { type: "base64", media_type: "application/pdf", data: toBase64(bytes) } } };
  }
  const data = decodeText(bytes);
  if (data.includes("\0")) throw new Error(`${name} をテキストとして読み取れませんでした。`);
  if (!data.trim()) throw new Error(`${name} は空のファイルです。`);
  return { name, bytes: new TextEncoder().encode(data).length, block: { type: "document", title: name, source: { type: "text", media_type: "text/plain", data } } };
}
