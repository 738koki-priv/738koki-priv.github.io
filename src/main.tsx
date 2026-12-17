import { createRoot } from "react-dom/client";
import { consumeReturn } from "./core/sync/oauth";
import { App } from "./ui/App";
import { reconnect } from "./ui/services";
import { startUpdates } from "./ui/update";
import "./ui/global.css";

// GitHub Pages では frame-ancestors を設定できないため、埋め込まれていたら何も描画しない（仕様8節）
/** Google の応答が遅いときは、待たせずにロック画面を出す。操作を始めたら、移動は取りやめる */
const DRAW_ANYWAY_MS = 1_500;

if (window.top === window.self) {
  const root = document.getElementById("root")!;
  const returned = consumeReturn(); // URL に付いたトークンを、描画より先に取り除く
  if (returned.kind === "popup") {
    root.textContent = "接続しました。この画面を閉じて、元の画面に戻ってください。";
    root.className = "popup-done";
  } else {
    startUpdates();
    let drawn = false;
    const draw = () => {
      if (!drawn) createRoot(root).render(<App returned={returned} />);
      drawn = true;
    };
    // 認可から戻った直後は、成否によらず、もう一度は移らない
    if (returned.kind === "none") {
      setTimeout(draw, DRAW_ANYWAY_MS);
      void reconnect.attempt().then((leaving) => {
        if (!leaving) draw();
      });
    } else draw();
  }
}
