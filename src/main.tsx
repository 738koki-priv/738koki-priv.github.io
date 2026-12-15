import { createRoot } from "react-dom/client";
import { App } from "./ui/App";
import "./ui/global.css";

// GitHub Pages では frame-ancestors を設定できないため、埋め込まれていたら何も描画しない（仕様8節）
if (window.top === window.self) {
  createRoot(document.getElementById("root")!).render(<App />);
}
