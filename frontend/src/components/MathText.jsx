import React, { useMemo } from "react";
import katex from "katex";
import "katex/dist/katex.min.css";
import {
  segmentMathText,
  normalizeToLatex,
  KATEX_MACROS,
} from "../lib/mathFormat.js";

function renderMathHtml(expr, displayMode) {
  const latex = normalizeToLatex(expr);
  if (!latex) return "";
  try {
    return katex.renderToString(latex, {
      displayMode: Boolean(displayMode),
      throwOnError: false,
      strict: false,
      trust: false,
      macros: KATEX_MACROS,
    });
  } catch {
    return "";
  }
}

export default function MathText({ text, inlineOnly = false }) {
  const rendered = useMemo(() => {
    if (text == null || text === "") return null;
    const segments = segmentMathText(String(text));
    if (segments.length === 0) return null;

    if (segments.length === 1 && segments[0].type === "text") {
      return segments[0].value;
    }

    return segments.map((seg, idx) => {
      if (seg.type !== "math") {
        return <React.Fragment key={idx}>{seg.value}</React.Fragment>;
      }
      const isDisplay = Boolean(seg.display) && !inlineOnly;
      const html = renderMathHtml(seg.value, isDisplay);
      if (!html) {
        return <React.Fragment key={idx}>{seg.value}</React.Fragment>;
      }
      if (isDisplay) {
        return (
          <div
            key={idx}
            className="math-block"
            dangerouslySetInnerHTML={{ __html: html }}
          />
        );
      }
      return (
        <span
          key={idx}
          className="math-inline"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      );
    });
  }, [text, inlineOnly]);

  return rendered;
}
