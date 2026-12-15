import { credentialsFromPassword } from "../src/core/unlock/master-password";
import type { ItemDraft } from "../src/core/vault/vault";
import { Vault } from "../src/core/vault/vault";

export const PASSWORD = "correct horse battery staple";

export const newVault = async () => Vault.create(await credentialsFromPassword(PASSWORD));

export const reopen = async (v: Vault, password = PASSWORD) =>
  Vault.open(await v.toBytes(), await credentialsFromPassword(password));

export const draft = (over: Partial<ItemDraft> = {}): ItemDraft => ({
  type: "login",
  title: "テスト",
  tags: [],
  favorite: false,
  values: {},
  extras: [],
  ...over,
});
