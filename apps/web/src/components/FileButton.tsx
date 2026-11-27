import { useRef } from "react";

interface Props {
  label: string;
  busy: boolean;
  onFile: (file: File) => void;
}

export function FileButton({ label, busy, onFile }: Props) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" disabled={busy} onClick={() => input.current?.click()}>
        {busy ? "Uploading…" : label}
      </button>
      <input
        ref={input}
        type="file"
        accept="application/pdf"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          // Cleared so that choosing the same file again still fires a change event.
          event.target.value = "";
          if (file) onFile(file);
        }}
      />
    </>
  );
}
