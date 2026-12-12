import React from "react";
import { inr, words } from "./util.js";

const GROUPS = [["Parts", "parts"], ["Labour", "labour"], ["Paint", "paint"], ["Lump sum", "total"]];
const group = (t) => (["labour", "paint", "total"].includes(t) ? t : "parts");

export function Composition({ lines }) {
  const sums = GROUPS.map(([label, key]) => ({
    label,
    key,
    sum: lines.filter((l) => group(l.part_type) === key).reduce((n, l) => n + (Number(l.amount_inr) || 0), 0),
  })).filter((g) => g.sum > 0);
  const total = sums.reduce((n, g) => n + g.sum, 0);
  if (!total) return null;
  return (
    <div className="composition">
      <div className="bar" aria-hidden="true">
        {sums.map((g) => <i key={g.key} className={g.key} style={{ flexGrow: g.sum }} />)}
      </div>
      <ul>
        {sums.map((g) => (
          <li key={g.key}><i className={g.key} />{g.label} {inr(g.sum)} ({Math.round((g.sum / total) * 100)}%)</li>
        ))}
      </ul>
    </div>
  );
}

export default function Lines({ lines, gross }) {
  return (
    <>
      <div className="scroll">
        <table>
          <thead><tr><th>Component or work</th><th>Classification</th><th>Action</th><th className="num">Amount</th></tr></thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}><td>{l.item}</td><td>{words(l.part_type)}</td><td>{words(l.action)}</td><td className="num">{inr(l.amount_inr)}</td></tr>
            ))}
          </tbody>
          <tfoot><tr><th colSpan="3">Gross estimate</th><th className="num">{inr(gross)}</th></tr></tfoot>
        </table>
      </div>
      <Composition lines={lines} />
    </>
  );
}
