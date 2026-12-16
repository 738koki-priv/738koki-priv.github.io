import { describe, expect, it } from "vitest";
import { decodeBase32, parseOtpauth, secondsLeft, toOtpauth, totpCode } from "../../src/core/totp/totp";

const bytes = (s: string) => new Uint8Array(new TextEncoder().encode(s));

describe("RFC 6238 付録B のテストベクトル", () => {
  const seeds = {
    "SHA-1": "12345678901234567890",
    "SHA-256": "12345678901234567890123456789012",
    "SHA-512": "1234567890123456789012345678901234567890123456789012345678901234",
  } as const;
  it.each([
    [59, "94287082", "46119246", "90693936"],
    [1111111109, "07081804", "68084774", "25091201"],
    [1111111111, "14050471", "67062674", "99943326"],
    [1234567890, "89005924", "91819424", "93441116"],
    [2000000000, "69279037", "90698825", "38618901"],
    [20000000000, "65353130", "77737706", "47863826"],
  ])("%i 秒", async (seconds, ...want) => {
    const got = await Promise.all(
      (Object.keys(seeds) as (keyof typeof seeds)[]).map((algorithm) =>
        totpCode({ secret: bytes(seeds[algorithm]), algorithm, digits: 8, period: 30 }, seconds * 1000),
      ),
    );
    expect(got).toEqual(want);
  });
});

it("Base32 を読む", () => {
  expect(decodeBase32("gezd gnbv-gy3t qojq====")).toEqual(bytes("1234567890"));
  expect(decodeBase32("ABC1")).toBeNull();
  expect(decodeBase32("")).toBeNull();
});

it("URI の指定に従い、対応しないものを拒む", () => {
  const base = "otpauth://totp/A:b?secret=GEZDGNBVGY3TQOJQ";
  expect(parseOtpauth(base)).toMatchObject({ algorithm: "SHA-1", digits: 6, period: 30 });
  expect(parseOtpauth(`${base}&algorithm=SHA256&digits=8&period=60`)).toMatchObject({
    algorithm: "SHA-256",
    digits: 8,
    period: 60,
  });
  for (const bad of [
    "otpauth://hotp/A?secret=GEZDGNBV&counter=1",
    "otpauth://totp/A",
    `${base}&encoder=steam`,
    `${base}&digits=5`,
    `${base}&period=0`,
    "https://example.com",
    "x",
  ]) {
    expect(parseOtpauth(bad), bad).toBeNull();
  }
});

it("秘密鍵だけの入力を URI にする", () => {
  const uri = toOtpauth("gezd gnbv gy3t qojq", "Git:Hub", "a b@c")!;
  expect(uri).toBe("otpauth://totp/Git%20Hub%3Aa%20b%40c?secret=GEZDGNBVGY3TQOJQ&issuer=Git%20Hub");
  expect(parseOtpauth(uri)!.secret).toEqual(bytes("1234567890"));
  expect(toOtpauth("はずれ", "", "")).toBeNull();
});

it("残り秒数", () => {
  const t = { secret: bytes("x"), algorithm: "SHA-1", digits: 6, period: 30 } as const;
  expect([0, 1, 29, 30].map((s) => secondsLeft(t, s * 1000))).toEqual([30, 29, 1, 30]);
});
