/**
 * 環境ごとの設定値。どれも秘密の値ではない。
 * 配信元やクライアントID を変えるときは、ここだけを書き換える。
 * Client secret はこのアプリでは使わない。リポジトリにも入れないこと。
 */
export const config = {
  appOrigin: "https://738koki-priv.github.io",
  googleClientId: "1014828132071-smhcohuqre5m1n2j1tj7bp4rn6p6v3ik.apps.googleusercontent.com",
  googleRedirectUri: "https://738koki-priv.github.io/",
  driveScope: "https://www.googleapis.com/auth/drive.file",
  vaultFileName: "vault.kdbx",
  /** 新しく Drive に置くときに作るフォルダ。作った後は、Drive の画面で名前も場所も変えられる */
  driveFolderName: "MyVault",
  guideUrl: "https://github.com/738koki-priv/738koki-priv.github.io/blob/main/docs/guide.md",
} as const;

/** クライアントID が未設定の間は、Drive 関連の UI を出さずローカルモードだけで動かす。 */
export function isDriveConfigured(clientId: string = config.googleClientId): boolean {
  return /^[\w-]+\.apps\.googleusercontent\.com$/.test(clientId);
}
