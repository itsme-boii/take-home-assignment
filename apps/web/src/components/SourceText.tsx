import { useEffect, useRef } from "react";

interface Props {
  versionNumber: number;
  text: string | null;
  quote: string | null;
}

/** The quote is an exact slice of this text, so a plain substring search is enough to find it. */
export function SourceText({ versionNumber, text, quote }: Props) {
  const panel = useRef<HTMLElement>(null);
  const mark = useRef<HTMLElement>(null);
  const start = text && quote ? text.indexOf(quote) : -1;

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
        {text && quote && start >= 0 ? (
          <>
            {text.slice(0, start)}
            <mark ref={mark}>{quote}</mark>
            {text.slice(start + quote.length)}
          </>
        ) : (
          text
        )}
      </pre>
    </aside>
  );
}
