const ua = navigator.userAgent;
export const isIPhone = /iPhone|iPad/.test(ua);
const isWindows = /Windows/.test(ua);

/** パスキーの一覧で見分けるための端末名 */
export const deviceName = isIPhone ? "iPhone" : isWindows ? "Windows" : "この端末";

/** 本人確認の呼び名。利用者が普段見ている名前に合わせる */
export const quickName = isIPhone ? "Face ID・Touch ID" : isWindows ? "Windows Hello" : "端末の本人確認";

export const passkeyNote = isIPhone
  ? "保存先を聞かれたら、Apple の「パスワード」を選んでください。ほかのアプリに保存すると使えないことがあります。"
  : isWindows
    ? "保存先を聞かれたら「Windows Hello」を選んでください。PIN は Windows のサインインと同じものです。"
    : "画面の案内に従って、この端末にパスキーを保存してください。";
