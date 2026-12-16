import { createRoot } from "react-dom/client";
import { consumeReturn } from "./core/sync/oauth";
import { App } from "./ui/App";
import { startUpdates } from "./ui/update";
import "./ui/global.css";

// GitHub Pages では frame-ancestors を設定できないため、埋め込まれていたら何も描画しない（仕様8節）
if (window.top === window.self) {
  const root = document.getElementById("root")!;
  const returned = consumeReturn(); // URL に付いたトークンを、描画より先に取り除く
  if (returned.kind === "popup") {
    root.textContent = "接続しました。この画面を閉じて、元の画面に戻ってください。";
    root.className = "popup-done";
  } else {
    startUpdates();
    createRoot(root).render(<App returned={returned} />);
  }
}
