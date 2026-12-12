import type { ReactNode } from "react";
import { Card, Q, Spinner } from "../components/ui";
import { Icon } from "../components/Icons";
import { useWeeklyReport } from "../hooks";
import { dateTime } from "../format";

export default function Reports() {
  const q = useWeeklyReport();
  return (
    <Card className="print-full" title="Weekly operator report" sub={q.data?.generated ? `Generated ${dateTime(q.data.generated)}` : "Uptime vs SLA, incidents, drivers and cost to serve"}
      right={<div className="no-print flex gap-2">
        <button className="btn sm" onClick={() => q.refetch()} disabled={q.isFetching}>{q.isFetching ? <Spinner size={12} /> : <Icon name="refresh" size={14} />}Refresh</button>
        <button className="btn primary sm" onClick={() => window.print()} disabled={!q.data}><Icon name="print" size={14} />Print</button>
      </div>}>
      <Q q={q} endpoint="/api/report/weekly">
        {(d) => <div className="md mx-auto max-w-[880px] py-2">{renderMarkdown(d.markdown || "")}</div>}
      </Q>
    </Card>
  );
}

// ------------------------------------------------------------------ tiny markdown renderer (builds React elements, never raw HTML)
function inline(text: string, key = "i"): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(__[^_]+__)|(\*[^*\s][^*]*\*)|(_[^_\s][^_]*_)|(\[[^\]]+\]\([^)\s]+\))/g;
  let last = 0, m: RegExpExecArray | null, n = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0], k = `${key}-${n++}`;
    if (m[1]) out.push(<code key={k}>{t.slice(1, -1)}</code>);
    else if (m[2] || m[3]) out.push(<strong key={k}>{inline(t.slice(2, -2), k)}</strong>);
    else if (m[4] || m[5]) out.push(<em key={k}>{inline(t.slice(1, -1), k)}</em>);
    else if (m[6]) {
      const mm = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(t)!;
      const href = /^(https?:|\/|#)/.test(mm[2]) ? mm[2] : "#";
      out.push(<a key={k} className="link" href={href} target={href.startsWith("http") ? "_blank" : undefined} rel="noopener noreferrer">{mm[1]}</a>);
    }
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const isTableSep = (l: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
const cells = (l: string) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());

function renderMarkdown(src: string): ReactNode[] {
  const lines = src.replace(/\r\n/g, "\n").split("\n");
  const out: ReactNode[] = [];
  let i = 0, k = 0;
  const key = () => `b${k++}`;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    // code fence
    if (/^\s*```/.test(line)) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
      i++;
      out.push(<pre key={key()}><code>{body.join("\n")}</code></pre>);
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      const lvl = Math.min(h[1].length, 4);
      const c = inline(h[2].replace(/\s#+\s*$/, ""), key());
      out.push(lvl === 1 ? <h1 key={key()}>{c}</h1> : lvl === 2 ? <h2 key={key()}>{c}</h2> : lvl === 3 ? <h3 key={key()}>{c}</h3> : <h4 key={key()} className="font-semibold">{c}</h4>);
      i++; continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push(<hr key={key()} />); i++; continue; }
    // table
    if (line.includes("|") && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const head = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) rows.push(cells(lines[i++]));
      out.push(
        <div key={key()} className="overflow-auto">
          <table>
            <thead><tr>{head.map((c, j) => <th key={j}>{inline(c, `h${j}`)}</th>)}</tr></thead>
            <tbody>{rows.map((r, ri) => <tr key={ri}>{head.map((_, j) => <td key={j}>{inline(r[j] ?? "", `c${ri}-${j}`)}</td>)}</tr>)}</tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (/^\s*>/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ""));
      out.push(<blockquote key={key()}>{renderMarkdown(body.join("\n"))}</blockquote>);
      continue;
    }
    const ul = /^\s*[-*+]\s+/, ol = /^\s*\d+[.)]\s+/;
    if (ul.test(line) || ol.test(line)) {
      const ordered = ol.test(line);
      const re = ordered ? ol : ul;
      const items: string[] = [];
      while (i < lines.length && (re.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
        if (re.test(lines[i])) items.push(lines[i].replace(re, ""));
        else items[items.length - 1] += " " + lines[i].trim();
        i++;
      }
      const lis = items.map((t, j) => <li key={j}>{inline(t, `l${k}-${j}`)}</li>);
      out.push(ordered ? <ol key={key()}>{lis}</ol> : <ul key={key()}>{lis}</ul>);
      continue;
    }
    // paragraph
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|\s*```|\s*>|\s*[-*+]\s+|\s*\d+[.)]\s+)/.test(lines[i]) &&
      !(lines[i].includes("|") && i + 1 < lines.length && isTableSep(lines[i + 1]))) para.push(lines[i++].trim());
    if (!para.length) { para.push(lines[i++].trim()); }
    out.push(<p key={key()}>{inline(para.join(" "), key())}</p>);
  }
  return out;
}
