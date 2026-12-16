import { describe, expect, it } from "vitest";
import { importTag, importTemplate, readImport } from "../../src/core/import/import";
import { decodeText, parseTable } from "../../src/core/import/table";

describe("表の読み取り", () => {
  it("引用符・改行・空行・BOM・CRLF", () => {
    expect(parseTable('﻿a,b\r\n"x, ""y""\r\nz",2\r\n\r\n,\n3,')).toEqual([
      ["a", "b"],
      ['x, "y"\r\nz', "2"],
      ["3", ""],
    ]);
  });
  it("タブ区切りと、セルの途中の引用符", () => {
    expect(parseTable('a\tb,c\n5" disk\t"q"')).toEqual([
      ["a", "b,c"],
      ['5" disk', "q"],
    ]);
  });
  it("閉じない引用符を拒む", () => {
    expect(() => parseTable('a,b\n"x,1\ny,2')).toThrow(expect.objectContaining({ code: "bad-table" }));
  });
  it("UTF-8 でなければ Shift_JIS で読む", () => {
    const sjis = new Uint8Array([0x96, 0xbc, 0x91, 0x4f, 0x2c, 0x83, 0x81, 0x83, 0x82]); // 名前,メモ
    expect(decodeText(sjis.buffer)).toBe("名前,メモ");
    expect(decodeText(new TextEncoder().encode("﻿名前").buffer)).toBe("名前");
  });
});

describe("項目への変換", () => {
  it("アプリの形式。種類ごとの列と、知らない列を扱う", () => {
    const { drafts, unknownTypes } = readImport(
      [
        "名前,種類,ユーザー名,パスワード,カード番号,有効期限,タグ,秘密の質問,部署",
        'GitHub,Web ログイン,me, p w ,,,"開発,共有",犬,研究室',
        "カード,クレジットカード,,,4111 1111,08/29,,,",
        "謎,なにか,u,,,,,,",
      ].join("\n"),
    );
    expect(drafts[0]).toEqual({
      type: "login",
      title: "GitHub",
      tags: ["開発", "共有"],
      favorite: false,
      values: { UserName: "me", Password: " p w " },
      extras: [
        { key: "秘密の質問", value: "犬", protected: true },
        { key: "部署", value: "研究室", protected: false },
      ],
    });
    expect(drafts[1]).toMatchObject({
      type: "card",
      values: { CardNumber: "4111 1111", Expiry: "08/29" },
      extras: [],
    });
    expect(drafts[2]!.type).toBe("login");
    expect(unknownTypes).toBe(1);
  });

  it("Chrome・Edge と iPhone の書き出し", () => {
    expect(readImport("name,url,username,password,note\nA,https://a.jp/,u,p,n").drafts[0]).toMatchObject({
      title: "A",
      values: { URL: "https://a.jp/", UserName: "u", Password: "p", Notes: "n" },
      extras: [],
    });
    const uri = "otpauth://totp/A:u?secret=GEZDGNBVGY3TQOJQ";
    expect(
      readImport(`Title,URL,Username,Password,Notes,OTPAuth\nA,https://a.jp/,u,p,,${uri}`).drafts[0],
    ).toMatchObject({ title: "A", values: { otp: uri, Password: "p" }, extras: [] });
  });

  it("名前がなければ URL から付け、読めないワンタイムパスワードは任意項目に残す", () => {
    const r = readImport("url,username,otp\nhttps://www.example.com/x,u,よめない");
    expect(r).toMatchObject({ unnamed: 1, badOtp: 1 });
    expect(r.drafts[0]).toMatchObject({
      title: "example.com",
      extras: [{ key: "otp 2", value: "よめない", protected: true }],
    });
  });

  it("タイプにない共通の列は、伏せ字の指定を保って残す", () => {
    const [d] = readImport("種類,名前,パスワード,ユーザー名\nクレジットカード,A,pw,u").drafts;
    expect(d!.extras).toEqual([
      { key: "Password", value: "pw", protected: true },
      { key: "UserName", value: "u", protected: false },
    ]);
  });

  it("まったく同じ行は1つにし、パスワードが違えば残す", () => {
    expect(readImport("name,password\nA,1\nA,1\nA,2").drafts).toHaveLength(2);
  });

  it("見出しや行がなければ知らせる", () => {
    expect(() => readImport("foo,bar\n1,2")).toThrow(expect.objectContaining({ code: "no-header" }));
    expect(() => readImport("")).toThrow(expect.objectContaining({ code: "no-header" }));
    expect(() => readImport("name\n")).toThrow(expect.objectContaining({ code: "no-rows" }));
  });

  it("ひな形を、そのまま読める", () => {
    const { drafts, unknownTypes, unnamed, badOtp } = readImport(importTemplate());
    expect(drafts.map((d) => d.type)).toEqual(["login", "card"]);
    expect(drafts.flatMap((d) => d.extras)).toEqual([]);
    expect([unknownTypes, unnamed, badOtp]).toEqual([0, 0, 0]);
  });

  it("取り込みのタグ", () => expect(importTag(new Date(2026, 0, 5))).toBe("imported-2026-01-05"));
});
