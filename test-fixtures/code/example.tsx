/** Deterministic-synthetic TSX fixture. React + JSX + generics. */
import { useMemo } from 'react';

interface CodonChartProps {
  sequence: string;
  table: Readonly<Record<string, string>>;
}

export function CodonChart({ sequence, table }: CodonChartProps): JSX.Element {
  const codons = useMemo(() => {
    const out: string[] = [];
    for (let i = 0; i + 3 <= sequence.length; i += 3) {
      out.push(sequence.slice(i, i + 3).toUpperCase());
    }
    return out;
  }, [sequence]);

  return (
    <ul className="codon-chart">
      {codons.map((c, i) => (
        <li key={i}>
          {c} → {table[c] ?? 'X'}
        </li>
      ))}
    </ul>
  );
}
