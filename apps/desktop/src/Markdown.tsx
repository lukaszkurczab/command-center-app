import { Fragment } from "react";
import { type Inline, parseMarkdown } from "./markdown.ts";

const Words = ({ parts }: { parts: Inline[] }) => (
  <>{parts.map((p, i) => (p.kind === "code" ? <code key={i}>{p.text}</code> : p.kind === "strong" ? <strong key={i}>{p.text}</strong> : p.kind === "em" ? <em key={i}>{p.text}</em> : <Fragment key={i}>{p.text}</Fragment>))}</>
);

export function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      {parseMarkdown(text).map((block, i) => {
        if (block.kind === "heading") return <h3 key={i} data-level={block.level}><Words parts={block.text} /></h3>;
        if (block.kind === "code") return <pre key={i}><code>{block.text}</code></pre>;
        if (block.kind === "list") {
          const items = block.items.map((item, n) => <li key={n}><Words parts={item} /></li>);
          return block.ordered ? <ol key={i} start={block.start}>{items}</ol> : <ul key={i}>{items}</ul>;
        }
        if (block.kind === "table") {
          return (
            <div key={i} className="scroll">
              <table><thead><tr>{block.head.map((c, n) => <th key={n}><Words parts={c} /></th>)}</tr></thead>
                <tbody>{block.rows.map((row, r) => <tr key={r}>{row.map((c, n) => <td key={n}><Words parts={c} /></td>)}</tr>)}</tbody></table>
            </div>
          );
        }
        const lines = block.lines.map((line, n) => <Fragment key={n}>{n > 0 && <br />}<Words parts={line} /></Fragment>);
        return block.kind === "quote" ? <blockquote key={i}>{lines}</blockquote> : <p key={i}>{lines}</p>;
      })}
    </div>
  );
}
