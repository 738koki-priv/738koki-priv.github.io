import { argon2d, argon2id } from "hash-wasm";

export interface Argon2Request {
  password: Uint8Array;
  salt: Uint8Array;
  memoryKiB: number;
  iterations: number;
  parallelism: number;
  length: number;
  type: "d" | "id";
}

/** WebAssembly の Argon2（v1.3）。ワーカーからもテストからも同じ関数を使う。 */
export function argon2Hash(req: Argon2Request): Promise<Uint8Array> {
  const run = req.type === "d" ? argon2d : argon2id;
  return run({
    password: req.password,
    salt: req.salt,
    memorySize: req.memoryKiB,
    iterations: req.iterations,
    parallelism: req.parallelism,
    hashLength: req.length,
    outputType: "binary",
  });
}
