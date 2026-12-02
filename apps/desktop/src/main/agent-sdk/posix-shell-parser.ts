export type ShellRedirectionOperator =
  | '>'
  | '>|'
  | '>>'
  | '&>'
  | '&>>'
  | '<>'
  | '<'
  | '<<'
  | '<<-'
  | '<<<'
  | '>&'
  | '<&';

export interface ParsedShellRedirection {
  fd: number | null;
  operator: ShellRedirectionOperator;
  target: string;
  isSafeFdDup: boolean;
  isOutputWrite: boolean;
}

export interface ParsedShellCommand {
  assignments: Array<{ name: string; value: string }>;
  words: string[];
  redirections: ParsedShellRedirection[];
}

export interface ParsedShellProgram {
  ok: boolean;
  commands: ParsedShellCommand[];
  hasCommandSubstitution: boolean;
  hasProcessSubstitution: boolean;
  hasSubshellOrGroup: boolean;
  hasBackground: boolean;
  hasOutputRedirection: boolean;
  hasHereDoc: boolean;
  hasEnvAssignments: boolean;
  hasParameterExpansionInCommand: boolean;
}

type Token =
  | {
      kind: 'word';
      value: string;
      quoted: boolean;
      eqPrefixQuoted: boolean;
      hasExpansion: boolean;
    }
  | { kind: 'op'; value: string }
  | { kind: 'redir'; fd: number | null; operator: ShellRedirectionOperator };

const REDIR_OPERATORS: readonly ShellRedirectionOperator[] = [
  '&>>',
  '<<-',
  '<<<',
  '&>',
  '>>',
  '>|',
  '<>',
  '>&',
  '<&',
  '<<',
  '>',
  '<',
];

const ENV_ASSIGNMENT_PATTERN = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s;

function scanBalancedParens(
  input: string,
  startIndex: number
): { endIndex: number; ok: boolean } {
  let depth = 1;
  let index = startIndex;
  let quote: "'" | '"' | null = null;
  while (index < input.length && depth > 0) {
    const ch = input[index];
    if (quote === "'") {
      if (ch === "'") quote = null;
      index += 1;
      continue;
    }
    if (quote === '"') {
      if (ch === '\\' && index + 1 < input.length) {
        index += 2;
        continue;
      }
      if (ch === '"') {
        quote = null;
        index += 1;
        continue;
      }
      if (ch === '$' && input[index + 1] === '(') {
        const nested = scanBalancedParens(input, index + 2);
        if (!nested.ok) return { endIndex: input.length, ok: false };
        index = nested.endIndex;
        continue;
      }
      index += 1;
      continue;
    }
    if (ch === '\\') {
      if (index + 1 >= input.length) return { endIndex: input.length, ok: false };
      index += 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      index += 1;
      continue;
    }
    if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
    }
    index += 1;
  }
  return { endIndex: index, ok: depth === 0 && quote === null };
}

function scanBackticks(input: string, startIndex: number): { endIndex: number; ok: boolean } {
  let index = startIndex;
  while (index < input.length) {
    const ch = input[index];
    if (ch === '\\') {
      if (index + 1 >= input.length) return { endIndex: input.length, ok: false };
      index += 2;
      continue;
    }
    if (ch === '`') {
      return { endIndex: index + 1, ok: true };
    }
    index += 1;
  }
  return { endIndex: input.length, ok: false };
}

function scanParameterBraces(
  input: string,
  startIndex: number
): { endIndex: number; ok: boolean; hasSubstitution: boolean } {
  let depth = 1;
  let index = startIndex;
  let quote: "'" | '"' | null = null;
  let hasSubstitution = false;
  while (index < input.length && depth > 0) {
    const ch = input[index];
    if (quote === "'") {
      if (ch === "'") quote = null;
      index += 1;
      continue;
    }
    if (ch === '\\') {
      if (index + 1 >= input.length) return { endIndex: input.length, ok: false, hasSubstitution };
      index += 2;
      continue;
    }
    if (ch === "'" && quote === null) {
      quote = "'";
      index += 1;
      continue;
    }
    if (ch === '"') {
      quote = quote === '"' ? null : '"';
      index += 1;
      continue;
    }
    if (ch === '$' && input[index + 1] === '(') {
      hasSubstitution = true;
      const nested = scanBalancedParens(input, index + 2);
      if (!nested.ok) return { endIndex: input.length, ok: false, hasSubstitution };
      index = nested.endIndex;
      continue;
    }
    if (ch === '`') {
      hasSubstitution = true;
      const nested = scanBackticks(input, index + 1);
      if (!nested.ok) return { endIndex: input.length, ok: false, hasSubstitution };
      index = nested.endIndex;
      continue;
    }
    if (quote === null) {
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
    }
    index += 1;
  }
  return { endIndex: index, ok: depth === 0 && quote === null, hasSubstitution };
}

function matchRedirOperator(input: string, index: number): ShellRedirectionOperator | null {
  for (const op of REDIR_OPERATORS) {
    if (input.startsWith(op, index)) return op;
  }
  return null;
}

export function parsePosixShellCommand(input: string): ParsedShellProgram {
  const result: ParsedShellProgram = {
    ok: true,
    commands: [],
    hasCommandSubstitution: false,
    hasProcessSubstitution: false,
    hasSubshellOrGroup: false,
    hasBackground: false,
    hasOutputRedirection: false,
    hasHereDoc: false,
    hasEnvAssignments: false,
    hasParameterExpansionInCommand: false,
  };

  const tokens: Token[] = [];
  let index = 0;

  while (index < input.length) {
    const ch = input[index];

    if (ch === ' ' || ch === '\t' || ch === '\r') {
      index += 1;
      continue;
    }

    if (ch === '\n') {
      tokens.push({ kind: 'op', value: '\n' });
      index += 1;
      continue;
    }

    if (ch === '#') {
      while (index < input.length && input[index] !== '\n') index += 1;
      continue;
    }

    if (input.startsWith('&&', index) || input.startsWith('||', index) || input.startsWith('|&', index)) {
      tokens.push({ kind: 'op', value: input.slice(index, index + 2) });
      index += 2;
      continue;
    }

    if (input.startsWith(';;', index)) {
      result.hasSubshellOrGroup = true;
      tokens.push({ kind: 'op', value: ';;' });
      index += 2;
      continue;
    }

    if (ch === ';' || ch === '|') {
      tokens.push({ kind: 'op', value: ch });
      index += 1;
      continue;
    }

    if (input.startsWith('<(', index) || input.startsWith('>(', index)) {
      result.hasProcessSubstitution = true;
      const scanned = scanBalancedParens(input, index + 2);
      if (!scanned.ok) {
        result.ok = false;
        return result;
      }
      tokens.push({
        kind: 'word',
        value: input.slice(index, scanned.endIndex),
        quoted: false,
        eqPrefixQuoted: false,
        hasExpansion: true,
      });
      index = scanned.endIndex;
      continue;
    }

    const directRedir = matchRedirOperator(input, index);
    if (directRedir) {
      tokens.push({ kind: 'redir', fd: null, operator: directRedir });
      index += directRedir.length;
      continue;
    }

    if (ch === '&') {
      result.hasBackground = true;
      tokens.push({ kind: 'op', value: '&' });
      index += 1;
      continue;
    }

    if (ch === '(' || ch === ')') {
      result.hasSubshellOrGroup = true;
      tokens.push({ kind: 'op', value: ch });
      index += 1;
      continue;
    }

    let word = '';
    let quoted = false;
    let sawUnquotedEq = false;
    let eqPrefixQuoted = false;
    let hasExpansion = false;
    let sawContent = false;

    while (index < input.length) {
      const c = input[index];

      if (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === ';' || c === '|') {
        break;
      }
      if (c === '(' || c === ')') {
        break;
      }
      if (c === '&') {
        break;
      }

      if (c === '<' || c === '>') {
        if (input.startsWith('<(', index) || input.startsWith('>(', index)) {
          result.hasProcessSubstitution = true;
          hasExpansion = true;
          sawContent = true;
          const scanned = scanBalancedParens(input, index + 2);
          if (!scanned.ok) {
            result.ok = false;
            return result;
          }
          word += input.slice(index, scanned.endIndex);
          index = scanned.endIndex;
          continue;
        }
        if (sawContent && !quoted && /^\d+$/.test(word)) {
          const redir = matchRedirOperator(input, index);
          if (redir) {
            tokens.push({ kind: 'redir', fd: Number.parseInt(word, 10), operator: redir });
            index += redir.length;
            sawContent = false;
            word = '';
            break;
          }
        }
        break;
      }

      if (c === '\\') {
        if (index + 1 >= input.length) {
          result.ok = false;
          return result;
        }
        const next = input[index + 1];
        if (next === '\n') {
          index += 2;
          continue;
        }
        word += next;
        sawContent = true;
        index += 2;
        continue;
      }

      if (c === "'") {
        if (!sawUnquotedEq) eqPrefixQuoted = true;
        quoted = true;
        sawContent = true;
        const close = input.indexOf("'", index + 1);
        if (close === -1) {
          result.ok = false;
          return result;
        }
        word += input.slice(index + 1, close);
        index = close + 1;
        continue;
      }

      if (c === '"') {
        if (!sawUnquotedEq) eqPrefixQuoted = true;
        quoted = true;
        sawContent = true;
        index += 1;
        let closed = false;
        while (index < input.length) {
          const dc = input[index];
          if (dc === '\\') {
            if (index + 1 >= input.length) {
              result.ok = false;
              return result;
            }
            const escaped = input[index + 1];
            if (escaped === '\n') {
              index += 2;
              continue;
            }
            if (escaped === '"' || escaped === '\\' || escaped === '$' || escaped === '`') {
              word += escaped;
            } else {
              word += `\\${escaped}`;
            }
            index += 2;
            continue;
          }
          if (dc === '"') {
            closed = true;
            index += 1;
            break;
          }
          if (dc === '$' && input[index + 1] === '(') {
            result.hasCommandSubstitution = true;
            hasExpansion = true;
            const scanned = scanBalancedParens(input, index + 2);
            if (!scanned.ok) {
              result.ok = false;
              return result;
            }
            word += input.slice(index, scanned.endIndex);
            index = scanned.endIndex;
            continue;
          }
          if (dc === '`') {
            result.hasCommandSubstitution = true;
            hasExpansion = true;
            const scanned = scanBackticks(input, index + 1);
            if (!scanned.ok) {
              result.ok = false;
              return result;
            }
            word += input.slice(index, scanned.endIndex);
            index = scanned.endIndex;
            continue;
          }
          if (dc === '$' && input[index + 1] === '{') {
            hasExpansion = true;
            const scanned = scanParameterBraces(input, index + 2);
            if (!scanned.ok) {
              result.ok = false;
              return result;
            }
            if (scanned.hasSubstitution) result.hasCommandSubstitution = true;
            word += input.slice(index, scanned.endIndex);
            index = scanned.endIndex;
            continue;
          }
          if (dc === '$' && index + 1 < input.length && /[A-Za-z_@*#?$!0-9-]/.test(input[index + 1])) {
            hasExpansion = true;
          }
          word += dc;
          index += 1;
        }
        if (!closed) {
          result.ok = false;
          return result;
        }
        continue;
      }

      if (c === '$' && input[index + 1] === "'") {
        quoted = true;
        sawContent = true;
        index += 2;
        let closed = false;
        while (index < input.length) {
          const ac = input[index];
          if (ac === '\\') {
            if (index + 1 >= input.length) {
              result.ok = false;
              return result;
            }
            word += input[index + 1];
            index += 2;
            continue;
          }
          if (ac === "'") {
            closed = true;
            index += 1;
            break;
          }
          word += ac;
          index += 1;
        }
        if (!closed) {
          result.ok = false;
          return result;
        }
        continue;
      }

      if (c === '$' && input[index + 1] === '(') {
        result.hasCommandSubstitution = true;
        hasExpansion = true;
        sawContent = true;
        const scanned = scanBalancedParens(input, index + 2);
        if (!scanned.ok) {
          result.ok = false;
          return result;
        }
        word += input.slice(index, scanned.endIndex);
        index = scanned.endIndex;
        continue;
      }

      if (c === '`') {
        result.hasCommandSubstitution = true;
        hasExpansion = true;
        sawContent = true;
        const scanned = scanBackticks(input, index + 1);
        if (!scanned.ok) {
          result.ok = false;
          return result;
        }
        word += input.slice(index, scanned.endIndex);
        index = scanned.endIndex;
        continue;
      }

      if (c === '$' && input[index + 1] === '{') {
        hasExpansion = true;
        sawContent = true;
        const scanned = scanParameterBraces(input, index + 2);
        if (!scanned.ok) {
          result.ok = false;
          return result;
        }
        if (scanned.hasSubstitution) result.hasCommandSubstitution = true;
        word += input.slice(index, scanned.endIndex);
        index = scanned.endIndex;
        continue;
      }

      if (c === '$' && index + 1 < input.length && /[A-Za-z_@*#?$!0-9-]/.test(input[index + 1])) {
        hasExpansion = true;
      }

      if (c === '=') {
        sawUnquotedEq = true;
      }

      word += c;
      sawContent = true;
      index += 1;
    }

    if (sawContent) {
      if (!quoted && (word === '{' || word === '}')) {
        result.hasSubshellOrGroup = true;
      }
      tokens.push({ kind: 'word', value: word, quoted, eqPrefixQuoted, hasExpansion });
    }
  }

  let current: ParsedShellCommand = { assignments: [], words: [], redirections: [] };
  const flushCommand = () => {
    if (current.words.length > 0 || current.assignments.length > 0 || current.redirections.length > 0) {
      result.commands.push(current);
      current = { assignments: [], words: [], redirections: [] };
    }
  };

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.kind === 'op') {
      flushCommand();
      continue;
    }
    if (token.kind === 'redir') {
      const next = tokens[i + 1];
      if (!next || next.kind !== 'word') {
        result.ok = false;
        return result;
      }
      i += 1;
      const target = next.value;
      const isSafeFdDup =
        token.operator === '>&' && /^(?:\d+|-)$/.test(target) && !next.hasExpansion;
      const isOutputWrite =
        token.operator === '>' ||
        token.operator === '>|' ||
        token.operator === '>>' ||
        token.operator === '&>' ||
        token.operator === '&>>' ||
        token.operator === '<>' ||
        (token.operator === '>&' && !isSafeFdDup);
      if (isOutputWrite) result.hasOutputRedirection = true;
      if (token.operator === '<<' || token.operator === '<<-' || token.operator === '<<<') {
        result.hasHereDoc = true;
      }
      current.redirections.push({
        fd: token.fd,
        operator: token.operator,
        target,
        isSafeFdDup,
        isOutputWrite,
      });
      continue;
    }

    if (current.words.length === 0 && !token.eqPrefixQuoted) {
      const match = ENV_ASSIGNMENT_PATTERN.exec(token.value);
      if (match) {
        current.assignments.push({ name: match[1], value: match[2] });
        result.hasEnvAssignments = true;
        continue;
      }
    }

    if (current.words.length === 0 && token.hasExpansion) {
      result.hasParameterExpansionInCommand = true;
    }
    current.words.push(token.value);
  }
  flushCommand();

  return result;
}
