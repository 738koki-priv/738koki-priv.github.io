import { useRef } from "react";
import { MAX_VAULT_BYTES } from "../core/vault/engine";

/** 大きすぎる .kdbx を、読み込む前に見分ける。 */
export const isTooLarge = (file: File | null): boolean => !!file && file.size > MAX_VAULT_BYTES;

interface Props {
  file: File | null;
  onPick: (file: File | null) => void;
  className: string | undefined;
  label?: string;
}

/** accept は付けない。iPhone は .kdbx を知らないため、付けるとファイルを選べなくなる。 */
export function FilePicker({ file, onPick, className, label = "ファイルを選ぶ" }: Props) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        hidden
        aria-label=".kdbx ファイル"
        onChange={(e) => onPick(e.target.files?.[0] ?? null)}
      />
      <button type="button" className={className} onClick={() => input.current?.click()}>
        {file ? file.name : label}
      </button>
    </>
  );
}
