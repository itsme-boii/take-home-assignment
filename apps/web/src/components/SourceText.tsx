import { findQuote } from "@document-review/extraction/evidence";
import { useEffect, useRef } from "react";

interface Props {
  versionNumber: number;
  text: string | null;
  quote: string | null;
}

/** Uses the validator's matcher, so the highlight is the occurrence that was accepted. */
export function SourceText({ versionNumber, text, quote }: Props) {
  const panel = useRef<HTMLElement>(null);
  const mark = useRef<HTMLElement>(null);
  const span = text && quote ? findQuote(text, quote)[0] : undefined;

  // Only the panel scrolls. scrollIntoView would also move the page, which on a phone jumps away
  // from the value being reviewed.
  useEffect(() => {
    const box = panel.current;
    if (!quote || !box || !mark.current) return;
    const outer = box.getBoundingClientRect();
    const inner = mark.current.getBoundingClientRect();
    if (inner.top < outer.top || inner.bottom > outer.bottom) {
      box.scrollTop += inner.top - outer.top - box.clientHeight / 3;
    }
  }, [quote]);

  return (
    <aside ref={panel} className="source pane" aria-label="Document text">
      <h2>From version {versionNumber}</h2>
      <pre>
        {text && span ? (
          <>
            {text.slice(0, span.start)}
            <mark ref={mark}>{text.slice(span.start, span.end)}</mark>
            {text.slice(span.end)}
          </>
        ) : (
          text
        )}
      </pre>
    </aside>
  );
}
