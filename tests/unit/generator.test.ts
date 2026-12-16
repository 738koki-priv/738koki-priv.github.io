import { expect, it } from "vitest";
import { DEFAULT_GENERATOR, characterClasses, generatePassword } from "../../src/core/generator/generator";

const off = { upper: false, lower: false, digits: false, symbols: false };

it("長さを守り、選んだ文字種を必ず含み、ほかを含まない", () => {
  for (const length of [8, 20, 64]) {
    for (let i = 0; i < 300; i++) {
      const p = generatePassword({ ...DEFAULT_GENERATOR, length });
      expect(p).toHaveLength(length);
      for (const re of [/[A-Z]/, /[a-z]/, /[0-9]/, /[^A-Za-z0-9]/]) expect(p).toMatch(re);
    }
  }
  expect(generatePassword({ ...DEFAULT_GENERATOR, ...off, digits: true, length: 30 })).toMatch(/^\d{30}$/);
});

it("紛らわしい文字を除く", () => {
  const options = { ...DEFAULT_GENERATOR, excludeAmbiguous: true, length: 64 };
  for (let i = 0; i < 200; i++) expect(generatePassword(options)).not.toMatch(/[Il1|O0o]/);
});

it("文字の出方に偏りがない", () => {
  const options = { ...DEFAULT_GENERATOR, ...off, lower: true, length: 64 };
  const counts = new Map<string, number>();
  const rounds = 4000;
  for (let i = 0; i < rounds; i++)
    for (const c of generatePassword(options)) counts.set(c, (counts.get(c) ?? 0) + 1);
  const expected = (rounds * 64) / 26;
  const chi = [...counts.values()].reduce((s, n) => s + (n - expected) ** 2 / expected, 0);
  expect(counts.size).toBe(26);
  expect(chi).toBeLessThan(61); // 自由度25、偶然に超える確率は 0.01% 未満
});

it("条件が成り立たなければ作らない", () => {
  expect(() => generatePassword({ ...DEFAULT_GENERATOR, ...off })).toThrow();
  expect(() => generatePassword({ ...DEFAULT_GENERATOR, length: 7 })).toThrow();
  expect(characterClasses({ ...DEFAULT_GENERATOR, symbols: false })).toHaveLength(3);
});
