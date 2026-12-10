/** Deterministic-synthetic JavaScript fixture. */
'use strict';

/**
 * Translate a nucleotide sequence using a codon table.
 * @param {string} sequence
 * @param {Record<string, string>} table
 * @returns {string}
 */
function translate(sequence, table) {
  const residues = [];
  for (let i = 0; i + 3 <= sequence.length; i += 3) {
    const codon = sequence.slice(i, i + 3).toUpperCase();
    residues.push(table[codon] ?? 'X');
  }
  return residues.join('');
}

module.exports = { translate };
