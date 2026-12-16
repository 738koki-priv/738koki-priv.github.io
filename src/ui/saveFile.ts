/** iPhone のホーム画面アプリではダウンロードが効かないことがあるため、共有メニューから保存してもらう。 */
export async function saveFile(file: File): Promise<void> {
  const standaloneIOS = (navigator as { standalone?: boolean }).standalone === true;
  if (standaloneIOS && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) throw e; // 共有メニューを閉じただけ
    }
    return;
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
