export interface GeneratorOptions {
  length: number;
  upper: boolean;
  lower: boolean;
  digits: boolean;
  symbols: boolean;
  /** 見分けにくい文字を使わない */
  excludeAmbiguous: boolean;
}

export const LENGTH_MIN = 8;
export const LENGTH_MAX = 64;
export const DEFAULT_GENERATOR: GeneratorOptions = {
  length: 20,
  upper: true,
  lower: true,
  digits: true,
  symbols: true,
  excludeAmbiguous: false,
};

const CLASSES = {
  upper: "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
  lower: "abcdefghijklmnopqrstuvwxyz",
  digits: "0123456789",
  symbols: "!#$%&()*+,-./:;<=>?@[]^_{|}~",
} as const;
const AMBIGUOUS = /[Il1|O0o]/g;

export function characterClasses(o: GeneratorOptions): string[] {
  return (Object.keys(CLASSES) as (keyof typeof CLASSES)[])
    .filter((name) => o[name])
    .map((name) => (o.excludeAmbiguous ? CLASSES[name].replace(AMBIGUOUS, "") : CLASSES[name]));
}

/** 0 以上 max 未満の一様な乱数。剰余の偏りが出る範囲の値は捨てて引き直す。 */
function randomIndex(max: number): number {
  const limit = 256 - (256 % max);
  const byte = new Uint8Array(1);
  do crypto.getRandomValues(byte);
  while (byte[0]! >= limit);
  return byte[0]! % max;
}

/**
 * 選んだ文字種をすべて含むパスワードを作る。
 * 含まないものは丸ごと作り直す。1文字だけ差し替えると、出やすい並びができるため。
 */
export function generatePassword(o: GeneratorOptions): string {
  const classes = characterClasses(o);
  if (classes.length === 0) throw new RangeError("no character class");
  if (!(o.length >= LENGTH_MIN && o.length <= LENGTH_MAX)) throw new RangeError("length");
  const all = classes.join("");
  for (;;) {
    const password = Array.from({ length: o.length }, () => all[randomIndex(all.length)]).join("");
    if (classes.every((chars) => [...chars].some((c) => password.includes(c)))) return password;
  }
}
