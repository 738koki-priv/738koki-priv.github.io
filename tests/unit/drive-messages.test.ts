import { expect, it } from "vitest";
import { VaultError } from "../../src/core/errors";
import { connectMessage, openFirstMessage, syncErrorMessage } from "../../src/ui/drive-messages";
import { errorMessage } from "../../src/ui/messages";

it("大きすぎて開けない理由を、ファイルの大きさと、展開後の大きさで分ける", () => {
  const inflated = new VaultError("too-large", "inflated");
  const onDrive = [
    syncErrorMessage({ error: "local", detail: "inflated" }),
    connectMessage(inflated),
    openFirstMessage(inflated),
  ];
  for (const text of onDrive) {
    expect(text).toContain("展開後 8 MiB まで");
    expect(text).not.toContain("32 MB");
  }
  expect(errorMessage(inflated)).toContain("64 MiB");
  expect(errorMessage(new VaultError("too-large"))).toContain("32 MB");
});

it("同期が止まった理由ごとに、直し方まで伝える", () => {
  for (const detail of ["retired-key", "unknown-key", "other-vault", null] as const)
    expect(syncErrorMessage({ error: "local", detail })).toContain("同期をやめる");
  expect(syncErrorMessage({ error: "local", detail: "too-large-to-send" })).toContain("Drive に送れません");
});
