/**
 * gzip を展開する前に、展開後の大きさを確かめる（D-37）。（セキュリティレビュー対象）
 * kdbxweb は上限なしに丸ごと展開するので、小さなファイルでメモリを使い果たせる。
 */
import { Gunzip } from "fflate";

/** 一度に渡す量。展開の倍率は最大で約 1000 倍なので、1回に増えるのは約 16 MiB まで */
const CHUNK = 16 * 1024;

/** gzip の末尾の4バイトにある、展開後の大きさの申告。 */
export const declaredSize = (gz: Uint8Array): number =>
  gz.length < 4 ? 0 : new DataView(gz.buffer, gz.byteOffset + gz.length - 4).getUint32(0, true);

/** 展開後の大きさを返す。max を超えると分かった時点で、展開をやめて refuse を呼ぶ（必ず例外を出すこと）。 */
export function inflatedSize(gz: Uint8Array, max: number, refuse: () => never): number {
  // kdbxweb が使う fflate の gunzipSync は、申告された大きさの領域を先に確保する
  if (declaredSize(gz) > max) refuse();
  // 申告は偽れるので、実際に少しずつ展開して数える
  let size = 0;
  const gunzip = new Gunzip((part) => {
    size += part.length;
    if (size > max) refuse();
  });
  for (let at = 0; at < gz.length; at += CHUNK) {
    const end = at + CHUNK;
    gunzip.push(gz.subarray(at, end), end >= gz.length);
  }
  return size;
}
