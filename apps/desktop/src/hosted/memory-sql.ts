import { HostedCapabilityError } from './errors';

export type SqlValue = string | number | boolean | null | Uint8Array;
export type SqlRow = Record<string, SqlValue>;

export interface TableConstraintSpec {
  readonly columns: readonly string[];
  readonly kind: 'primary' | 'unique';
}

export interface QueryTableStore {
  getRows(tableName: string): readonly SqlRow[];
  lookupUnique?(
    tableName: string,
    column: string,
    value: SqlValue
  ): readonly SqlRow[] | undefined;
}

type Token =
  | { kind: 'ident'; value: string; quoted: boolean }
  | { kind: 'string'; value: string }
  | { kind: 'number'; value: number }
  | { kind: 'param'; index: number }
  | { kind: 'op'; value: string }
  | { kind: 'punct'; value: '(' | ')' | ',' | '.' | ';' }
  | { kind: 'eof' };

export type BinaryOp =
  | 'OR'
  | 'AND'
  | '='
  | '!='
  | '<'
  | '<='
  | '>'
  | '>='
  | 'IS'
  | 'IS NOT'
  | '||'
  | '+'
  | '-'
  | '*'
  | '/'
  | '%';

export type Expr =
  | { kind: 'literal'; value: SqlValue }
  | { kind: 'param'; index: number }
  | { kind: 'column'; table?: string; column: string; quoted: boolean }
  | { kind: 'unary'; op: 'NOT' | '-' | '+'; operand: Expr }
  | { kind: 'binary'; op: BinaryOp; left: Expr; right: Expr }
  | { kind: 'is_null'; expr: Expr; negated: boolean }
  | { kind: 'in_list'; expr: Expr; values: Expr[]; negated: boolean }
  | { kind: 'in_subquery'; expr: Expr; query: SelectStmt; negated: boolean }
  | { kind: 'between'; expr: Expr; low: Expr; high: Expr; negated: boolean }
  | { kind: 'like'; expr: Expr; pattern: Expr; escape?: Expr; negated: boolean }
  | { kind: 'exists'; query: SelectStmt; negated: boolean }
  | { kind: 'subquery'; query: SelectStmt }
  | { kind: 'case'; base?: Expr; whens: Array<{ when: Expr; then: Expr }>; elseExpr?: Expr }
  | { kind: 'call'; name: string; distinct: boolean; args: Expr[]; star: boolean }
  | { kind: 'cast'; expr: Expr; targetType: string };

export type SelectItem =
  | { kind: 'star'; table?: string }
  | { kind: 'expr'; expr: Expr; outputName: string };

export type TableRef =
  | { kind: 'table'; schema?: string; name: string; alias: string }
  | { kind: 'subquery'; query: SelectStmt; alias: string };

export interface JoinClause {
  readonly kind: 'inner' | 'left' | 'cross';
  readonly table: TableRef;
  readonly on?: Expr;
}

export interface OrderByItem {
  readonly expr: Expr;
  readonly direction: 'ASC' | 'DESC';
  readonly nulls?: 'FIRST' | 'LAST';
}

export type CompoundOp = 'UNION' | 'UNION ALL' | 'INTERSECT' | 'EXCEPT';

export interface SelectStmt {
  readonly kind: 'select';
  readonly distinct: boolean;
  readonly columns: readonly SelectItem[];
  readonly from: TableRef | null;
  readonly joins: readonly JoinClause[];
  readonly where?: Expr;
  readonly groupBy: readonly Expr[];
  readonly having?: Expr;
  readonly compounds?: readonly { readonly op: CompoundOp; readonly query: SelectStmt }[];
  readonly orderBy: readonly OrderByItem[];
  readonly limit?: Expr;
  readonly offset?: Expr;
}

export interface Assignment {
  readonly column: string;
  readonly value: Expr;
}

export interface InsertStmt {
  readonly kind: 'insert';
  readonly orMode: 'IGNORE' | 'REPLACE' | null;
  readonly schema?: string;
  readonly table: string;
  readonly columns: readonly string[];
  readonly source:
    | { readonly kind: 'values'; readonly rows: readonly (readonly Expr[])[] }
    | { readonly kind: 'select'; readonly query: SelectStmt };
  readonly onConflict?: {
    readonly columns: readonly string[];
    readonly action:
      | { readonly kind: 'nothing' }
      | {
          readonly kind: 'update';
          readonly assignments: readonly Assignment[];
          readonly where?: Expr;
        };
  };
}

export interface UpdateStmt {
  readonly kind: 'update';
  readonly schema?: string;
  readonly table: string;
  readonly alias?: string;
  readonly assignments: readonly Assignment[];
  readonly where?: Expr;
}

export interface DeleteStmt {
  readonly kind: 'delete';
  readonly schema?: string;
  readonly table: string;
  readonly alias?: string;
  readonly where?: Expr;
}

export interface CreateStmt {
  readonly kind: 'create';
  readonly target: 'table' | 'index';
  readonly tableName?: string;
  readonly constraints: readonly TableConstraintSpec[];
}

export type SqlStatement = SelectStmt | InsertStmt | UpdateStmt | DeleteStmt | CreateStmt;

const CLAUSE_KEYWORDS = new Set([
  'WHERE',
  'JOIN',
  'INNER',
  'LEFT',
  'RIGHT',
  'FULL',
  'OUTER',
  'CROSS',
  'NATURAL',
  'ON',
  'USING',
  'ORDER',
  'GROUP',
  'HAVING',
  'LIMIT',
  'OFFSET',
  'SET',
  'VALUES',
  'INTO',
  'FROM',
  'SELECT',
  'UNION',
  'EXCEPT',
  'INTERSECT',
  'AS',
  'AND',
  'OR',
  'END',
  'ELSE',
  'WHEN',
  'THEN',
  'BY',
  'ASC',
  'DESC',
  'NULLS',
]);

const AGGREGATE_FUNCTIONS = new Set(['count', 'sum', 'min', 'max', 'avg', 'group_concat']);

const SCALAR_FUNCTIONS = new Set([
  'json_valid',
  'json_extract',
  'coalesce',
  'ifnull',
  'nullif',
  'lower',
  'upper',
  'trim',
  'ltrim',
  'rtrim',
  'length',
  'substr',
  'substring',
  'instr',
  'replace',
  'abs',
  'typeof',
  'min',
  'max',
]);

export function normalizeIdentifier(value: string): string {
  return value.toLowerCase();
}

export function getRowValue(row: SqlRow, column: string): SqlValue | undefined {
  if (column in row) return row[column];
  const lower = column.toLowerCase();
  const match = Object.keys(row).find((key) => key.toLowerCase() === lower);
  return match === undefined ? undefined : row[match];
}

export function setRowValue(row: SqlRow, column: string, value: SqlValue): void {
  const lower = column.toLowerCase();
  const match = Object.keys(row).find((key) => key.toLowerCase() === lower);
  row[match ?? column] = value;
}

function tokenizeSql(sql: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  let nextParamIndex = 0;

  while (index < sql.length) {
    const ch = sql[index];
    if (/\s/u.test(ch)) {
      index += 1;
      continue;
    }
    if (ch === '-' && sql[index + 1] === '-') {
      index += 2;
      while (index < sql.length && sql[index] !== '\n') index += 1;
      continue;
    }
    if (ch === '/' && sql[index + 1] === '*') {
      const end = sql.indexOf('*/', index + 2);
      if (end < 0) throw new HostedCapabilityError('db.unterminated-comment');
      index = end + 2;
      continue;
    }
    if (ch === "'") {
      index += 1;
      let value = '';
      let closed = false;
      while (index < sql.length) {
        if (sql[index] === "'") {
          if (sql[index + 1] === "'") {
            value += "'";
            index += 2;
          } else {
            index += 1;
            closed = true;
            break;
          }
        } else {
          value += sql[index];
          index += 1;
        }
      }
      if (!closed) throw new HostedCapabilityError('db.unterminated-string');
      tokens.push({ kind: 'string', value });
      continue;
    }
    if (ch === '"' || ch === '`' || ch === '[') {
      const close = ch === '[' ? ']' : ch;
      index += 1;
      let value = '';
      let closed = false;
      while (index < sql.length) {
        if (sql[index] === close) {
          if (close !== ']' && sql[index + 1] === close) {
            value += close;
            index += 2;
          } else {
            index += 1;
            closed = true;
            break;
          }
        } else {
          value += sql[index];
          index += 1;
        }
      }
      if (!closed) throw new HostedCapabilityError('db.unterminated-identifier');
      tokens.push({ kind: 'ident', value, quoted: true });
      continue;
    }
    if (ch === '?') {
      index += 1;
      let digits = '';
      while (index < sql.length && /[0-9]/u.test(sql[index])) {
        digits += sql[index];
        index += 1;
      }
      if (digits) {
        const numbered = Number.parseInt(digits, 10) - 1;
        if (!Number.isSafeInteger(numbered) || numbered < 0) {
          throw new HostedCapabilityError('db.invalid-parameter');
        }
        tokens.push({ kind: 'param', index: numbered });
        nextParamIndex = Math.max(nextParamIndex, numbered + 1);
      } else {
        tokens.push({ kind: 'param', index: nextParamIndex++ });
      }
      continue;
    }
    if (/[0-9]/u.test(ch) || (ch === '.' && /[0-9]/u.test(sql[index + 1] ?? ''))) {
      const start = index;
      while (index < sql.length && /[0-9]/u.test(sql[index])) index += 1;
      if (sql[index] === '.') {
        index += 1;
        while (index < sql.length && /[0-9]/u.test(sql[index])) index += 1;
      }
      if (sql[index] === 'e' || sql[index] === 'E') {
        index += 1;
        if (sql[index] === '+' || sql[index] === '-') index += 1;
        const expStart = index;
        while (index < sql.length && /[0-9]/u.test(sql[index])) index += 1;
        if (index === expStart) throw new HostedCapabilityError('db.invalid-number');
      }
      const num = Number(sql.slice(start, index));
      if (!Number.isFinite(num)) throw new HostedCapabilityError('db.invalid-number');
      tokens.push({ kind: 'number', value: num });
      continue;
    }
    const two = sql.slice(index, index + 2);
    if (two === '||' || two === '!=' || two === '<>' || two === '<=' || two === '>=') {
      tokens.push({ kind: 'op', value: two === '<>' ? '!=' : two });
      index += 2;
      continue;
    }
    if (ch === '(' || ch === ')' || ch === ',' || ch === '.' || ch === ';') {
      tokens.push({ kind: 'punct', value: ch });
      index += 1;
      continue;
    }
    if (
      ch === '=' ||
      ch === '<' ||
      ch === '>' ||
      ch === '+' ||
      ch === '-' ||
      ch === '*' ||
      ch === '/' ||
      ch === '%'
    ) {
      tokens.push({ kind: 'op', value: ch });
      index += 1;
      continue;
    }
    if (/[A-Za-z_]/u.test(ch)) {
      const start = index;
      while (index < sql.length && /[A-Za-z0-9_]/u.test(sql[index])) index += 1;
      tokens.push({ kind: 'ident', value: sql.slice(start, index), quoted: false });
      continue;
    }
    throw new HostedCapabilityError(`db.sql-token:${ch}`);
  }

  tokens.push({ kind: 'eof' });
  return tokens;
}

class SqlParser {
  private pos = 0;

  constructor(private readonly tokens: readonly Token[]) {}

  private peek(offset = 0): Token {
    return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)];
  }

  private next(): Token {
    const token = this.peek();
    if (this.pos < this.tokens.length - 1) this.pos += 1;
    return token;
  }

  private isKeyword(word: string, offset = 0): boolean {
    const token = this.peek(offset);
    return token.kind === 'ident' && !token.quoted && token.value.toUpperCase() === word;
  }

  private matchKeyword(word: string): boolean {
    if (!this.isKeyword(word)) return false;
    this.next();
    return true;
  }

  private expectKeyword(word: string): void {
    if (!this.matchKeyword(word)) {
      throw new HostedCapabilityError(`db.sql-syntax:expected-${word}`);
    }
  }

  private matchPunct(value: '(' | ')' | ',' | '.' | ';'): boolean {
    const token = this.peek();
    if (token.kind === 'punct' && token.value === value) {
      this.next();
      return true;
    }
    return false;
  }

  private expectPunct(value: '(' | ')' | ',' | '.' | ';'): void {
    if (!this.matchPunct(value)) {
      throw new HostedCapabilityError(`db.sql-syntax:expected-${value}`);
    }
  }

  private matchOp(value: string): boolean {
    const token = this.peek();
    if (token.kind === 'op' && token.value === value) {
      this.next();
      return true;
    }
    return false;
  }

  private expectIdent(): { value: string; quoted: boolean } {
    const token = this.next();
    if (token.kind !== 'ident') {
      throw new HostedCapabilityError('db.sql-syntax:expected-identifier');
    }
    return { value: token.value, quoted: token.quoted };
  }

  private parseTableIdentifier(): { schema?: string; name: string } {
    const first = this.expectIdent().value;
    if (this.matchPunct('.')) {
      const second = this.expectIdent().value;
      return { schema: first, name: second };
    }
    return { name: first };
  }

  private parseOptionalAlias(): string | undefined {
    if (this.matchKeyword('AS')) {
      return this.expectIdent().value;
    }
    const token = this.peek();
    if (
      token.kind === 'ident' &&
      (token.quoted || !CLAUSE_KEYWORDS.has(token.value.toUpperCase()))
    ) {
      this.next();
      return token.value;
    }
    return undefined;
  }

  parseStatement(): SqlStatement {
    let stmt: SqlStatement;
    if (this.isKeyword('SELECT')) {
      stmt = this.parseSelect();
    } else if (this.isKeyword('INSERT')) {
      stmt = this.parseInsert();
    } else if (this.isKeyword('UPDATE')) {
      stmt = this.parseUpdate();
    } else if (this.isKeyword('DELETE')) {
      stmt = this.parseDelete();
    } else if (this.isKeyword('CREATE')) {
      stmt = this.parseCreate();
    } else {
      throw new HostedCapabilityError('db.sql-unsupported-statement');
    }
    this.matchPunct(';');
    if (this.peek().kind !== 'eof') {
      throw new HostedCapabilityError('db.sql-unexpected-trailing-tokens');
    }
    return stmt;
  }

  private isEndOrSemicolon(): boolean {
    const token = this.peek();
    return token.kind === 'eof' || (token.kind === 'punct' && token.value === ';');
  }

  private parseSelectCore(): SelectStmt {
    this.expectKeyword('SELECT');
    const distinct = this.matchKeyword('DISTINCT');
    if (!distinct) this.matchKeyword('ALL');

    const columns: SelectItem[] = [];
    do {
      const nextOne = this.peek(1);
      const nextTwo = this.peek(2);
      if (this.matchOp('*')) {
        columns.push({ kind: 'star' });
      } else if (
        this.peek().kind === 'ident' &&
        nextOne.kind === 'punct' &&
        nextOne.value === '.' &&
        nextTwo.kind === 'op' &&
        nextTwo.value === '*'
      ) {
        const table = this.expectIdent().value;
        this.expectPunct('.');
        this.matchOp('*');
        columns.push({ kind: 'star', table });
      } else {
        const expr = this.parseExpr();
        const alias = this.parseOptionalAlias();
        columns.push({
          kind: 'expr',
          expr,
          outputName: alias ?? defaultOutputName(expr),
        });
      }
    } while (this.matchPunct(','));

    let from: TableRef | null = null;
    const joins: JoinClause[] = [];

    if (this.matchKeyword('FROM')) {
      from = this.parseTableRef();
      for (;;) {
        if (this.matchPunct(',')) {
          joins.push({ kind: 'cross', table: this.parseTableRef() });
          continue;
        }
        let joinKind: 'inner' | 'left' | 'cross' | null = null;
        if (this.matchKeyword('JOIN')) {
          joinKind = 'inner';
        } else if (this.matchKeyword('INNER')) {
          this.expectKeyword('JOIN');
          joinKind = 'inner';
        } else if (this.matchKeyword('LEFT')) {
          this.matchKeyword('OUTER');
          this.expectKeyword('JOIN');
          joinKind = 'left';
        } else if (this.matchKeyword('CROSS')) {
          this.expectKeyword('JOIN');
          joinKind = 'cross';
        }
        if (!joinKind) break;
        const table = this.parseTableRef();
        let on: Expr | undefined;
        if (this.matchKeyword('ON')) {
          on = this.parseExpr();
        } else if (joinKind !== 'cross') {
          throw new HostedCapabilityError('db.sql-join-missing-on');
        }
        joins.push({ kind: joinKind, table, on });
      }
    }

    const where = this.matchKeyword('WHERE') ? this.parseExpr() : undefined;

    const groupBy: Expr[] = [];
    if (this.matchKeyword('GROUP')) {
      this.expectKeyword('BY');
      do {
        groupBy.push(this.parseExpr());
      } while (this.matchPunct(','));
    }

    const having = this.matchKeyword('HAVING') ? this.parseExpr() : undefined;

    return {
      kind: 'select',
      distinct,
      columns,
      from,
      joins,
      where,
      groupBy,
      having,
      orderBy: [],
    };
  }

  private parseSelect(): SelectStmt {
    const first = this.parseSelectCore();
    const compounds: Array<{ op: CompoundOp; query: SelectStmt }> = [];
    for (;;) {
      let op: CompoundOp | null = null;
      if (this.matchKeyword('UNION')) {
        op = this.matchKeyword('ALL') ? 'UNION ALL' : 'UNION';
      } else if (this.matchKeyword('INTERSECT')) {
        op = 'INTERSECT';
      } else if (this.matchKeyword('EXCEPT')) {
        op = 'EXCEPT';
      }
      if (!op) break;
      compounds.push({ op, query: this.parseSelectCore() });
    }

    const orderBy: OrderByItem[] = [];
    if (this.matchKeyword('ORDER')) {
      this.expectKeyword('BY');
      do {
        const expr = this.parseExpr();
        let direction: 'ASC' | 'DESC' = 'ASC';
        if (this.matchKeyword('DESC')) {
          direction = 'DESC';
        } else {
          this.matchKeyword('ASC');
        }
        let nulls: 'FIRST' | 'LAST' | undefined;
        if (this.matchKeyword('NULLS')) {
          if (this.matchKeyword('FIRST')) nulls = 'FIRST';
          else if (this.matchKeyword('LAST')) nulls = 'LAST';
          else throw new HostedCapabilityError('db.sql-syntax:expected-nulls-order');
        }
        orderBy.push({ expr, direction, nulls });
      } while (this.matchPunct(','));
    }

    let limit: Expr | undefined;
    let offset: Expr | undefined;
    if (this.matchKeyword('LIMIT')) {
      limit = this.parseExpr();
      if (this.matchKeyword('OFFSET')) {
        offset = this.parseExpr();
      } else if (this.matchPunct(',')) {
        offset = limit;
        limit = this.parseExpr();
      }
    }

    return {
      ...first,
      ...(compounds.length > 0 ? { compounds } : {}),
      orderBy,
      limit,
      offset,
    };
  }

  private parseTableRef(): TableRef {
    if (this.matchPunct('(')) {
      const query = this.parseSelect();
      this.expectPunct(')');
      const alias = this.parseOptionalAlias() ?? '__subquery';
      return { kind: 'subquery', query, alias };
    }
    const { schema, name } = this.parseTableIdentifier();
    const alias = this.parseOptionalAlias() ?? name;
    return { kind: 'table', schema, name, alias };
  }

  private parseInsert(): InsertStmt {
    this.expectKeyword('INSERT');
    let orMode: 'IGNORE' | 'REPLACE' | null = null;
    if (this.matchKeyword('OR')) {
      if (this.matchKeyword('IGNORE')) orMode = 'IGNORE';
      else if (this.matchKeyword('REPLACE')) orMode = 'REPLACE';
      else throw new HostedCapabilityError('db.sql-unsupported-insert-or');
    }
    this.expectKeyword('INTO');
    const { schema, name: table } = this.parseTableIdentifier();

    this.expectPunct('(');
    const columns: string[] = [];
    do {
      columns.push(this.expectIdent().value);
    } while (this.matchPunct(','));
    this.expectPunct(')');

    let source: InsertStmt['source'];
    if (this.matchKeyword('VALUES')) {
      const rows: Expr[][] = [];
      do {
        this.expectPunct('(');
        const values: Expr[] = [];
        do {
          values.push(this.parseExpr());
        } while (this.matchPunct(','));
        this.expectPunct(')');
        if (values.length !== columns.length) {
          throw new HostedCapabilityError('db.insert-value-count');
        }
        rows.push(values);
      } while (this.matchPunct(','));
      source = { kind: 'values', rows };
    } else if (this.isKeyword('SELECT')) {
      source = { kind: 'select', query: this.parseSelect() };
    } else {
      throw new HostedCapabilityError('db.sql-unsupported-insert-source');
    }

    let onConflict: InsertStmt['onConflict'];
    if (this.matchKeyword('ON')) {
      this.expectKeyword('CONFLICT');
      const conflictColumns: string[] = [];
      if (this.matchPunct('(')) {
        do {
          const first = this.expectIdent().value;
          const col = this.matchPunct('.') ? this.expectIdent().value : first;
          conflictColumns.push(col);
        } while (this.matchPunct(','));
        this.expectPunct(')');
      }
      this.expectKeyword('DO');
      if (this.matchKeyword('NOTHING')) {
        onConflict = { columns: conflictColumns, action: { kind: 'nothing' } };
      } else if (this.matchKeyword('UPDATE')) {
        this.expectKeyword('SET');
        const assignments = this.parseAssignments();
        const where = this.matchKeyword('WHERE') ? this.parseExpr() : undefined;
        onConflict = {
          columns: conflictColumns,
          action: { kind: 'update', assignments, where },
        };
      } else {
        throw new HostedCapabilityError('db.sql-unsupported-conflict-action');
      }
    }

    return {
      kind: 'insert',
      orMode,
      schema,
      table,
      columns,
      source,
      onConflict,
    };
  }

  private parseAssignments(): Assignment[] {
    const assignments: Assignment[] = [];
    do {
      const first = this.expectIdent().value;
      const column = this.matchPunct('.') ? this.expectIdent().value : first;
      if (!this.matchOp('=')) {
        throw new HostedCapabilityError('db.upsert-assignment');
      }
      const value = this.parseExpr();
      assignments.push({ column, value });
    } while (this.matchPunct(','));
    return assignments;
  }

  private parseUpdate(): UpdateStmt {
    this.expectKeyword('UPDATE');
    const { schema, name: table } = this.parseTableIdentifier();
    const alias = this.parseOptionalAlias();
    this.expectKeyword('SET');
    const assignments = this.parseAssignments();
    const where = this.matchKeyword('WHERE') ? this.parseExpr() : undefined;
    return {
      kind: 'update',
      schema,
      table,
      alias,
      assignments,
      where,
    };
  }

  private parseDelete(): DeleteStmt {
    this.expectKeyword('DELETE');
    this.expectKeyword('FROM');
    const { schema, name: table } = this.parseTableIdentifier();
    const alias = this.parseOptionalAlias();
    const where = this.matchKeyword('WHERE') ? this.parseExpr() : undefined;
    return {
      kind: 'delete',
      schema,
      table,
      alias,
      where,
    };
  }

  private parseCreate(): CreateStmt {
    this.expectKeyword('CREATE');
    this.matchKeyword('TEMP') || this.matchKeyword('TEMPORARY');
    const unique = this.matchKeyword('UNIQUE');
    if (!unique && this.matchKeyword('TABLE')) {
      if (this.matchKeyword('IF')) {
        this.expectKeyword('NOT');
        this.expectKeyword('EXISTS');
      }
      const { name: tableName } = this.parseTableIdentifier();
      const constraints: TableConstraintSpec[] = [];
      if (this.matchPunct('(')) {
        let depth = 1;
        const clauseTokens: Token[][] = [[]];
        while (depth > 0 && this.peek().kind !== 'eof') {
          const token = this.next();
          if (token.kind === 'punct' && token.value === '(') {
            depth += 1;
            clauseTokens[clauseTokens.length - 1].push(token);
          } else if (token.kind === 'punct' && token.value === ')') {
            depth -= 1;
            if (depth > 0) clauseTokens[clauseTokens.length - 1].push(token);
          } else if (token.kind === 'punct' && token.value === ',' && depth === 1) {
            clauseTokens.push([]);
          } else {
            clauseTokens[clauseTokens.length - 1].push(token);
          }
        }
        if (depth !== 0) throw new HostedCapabilityError('db.sql-unclosed-create-table');
        for (const clause of clauseTokens) {
          const extracted = extractTableClauseConstraint(clause);
          if (extracted) constraints.push(extracted);
        }
      }
      while (!this.isEndOrSemicolon()) {
        this.next();
      }
      return { kind: 'create', target: 'table', tableName, constraints };
    }
    if (this.matchKeyword('INDEX')) {
      if (this.matchKeyword('IF')) {
        this.expectKeyword('NOT');
        this.expectKeyword('EXISTS');
      }
      this.parseTableIdentifier();
      this.expectKeyword('ON');
      const { name: tableName } = this.parseTableIdentifier();
      const columns: string[] = [];
      if (this.matchPunct('(')) {
        do {
          columns.push(this.expectIdent().value);
          this.matchKeyword('ASC') || this.matchKeyword('DESC');
        } while (this.matchPunct(','));
        this.expectPunct(')');
      }
      const constraints: TableConstraintSpec[] =
        unique && columns.length > 0 ? [{ columns, kind: 'unique' }] : [];
      while (!this.isEndOrSemicolon()) {
        this.next();
      }
      return { kind: 'create', target: 'index', tableName, constraints };
    }
    throw new HostedCapabilityError('db.sql-unsupported-create');
  }

  private parseExpr(): Expr {
    return this.parseOr();
  }

  private parseOr(): Expr {
    let left = this.parseAnd();
    while (this.matchKeyword('OR')) {
      left = { kind: 'binary', op: 'OR', left, right: this.parseAnd() };
    }
    return left;
  }

  private parseAnd(): Expr {
    let left = this.parseNot();
    while (this.matchKeyword('AND')) {
      left = { kind: 'binary', op: 'AND', left, right: this.parseNot() };
    }
    return left;
  }

  private parseNot(): Expr {
    if (this.matchKeyword('NOT')) {
      if (this.matchKeyword('EXISTS')) {
        this.expectPunct('(');
        const query = this.parseSelect();
        this.expectPunct(')');
        return { kind: 'exists', query, negated: true };
      }
      return { kind: 'unary', op: 'NOT', operand: this.parseNot() };
    }
    return this.parseComparison();
  }

  private parseComparison(): Expr {
    let left = this.parseConcat();
    for (;;) {
      if (this.matchKeyword('IS')) {
        const negated = this.matchKeyword('NOT');
        if (this.matchKeyword('NULL')) {
          left = { kind: 'is_null', expr: left, negated };
          continue;
        }
        const right = this.parseConcat();
        left = { kind: 'binary', op: negated ? 'IS NOT' : 'IS', left, right };
        continue;
      }
      const negated = this.isKeyword('NOT') && (this.isKeyword('IN', 1) || this.isKeyword('LIKE', 1) || this.isKeyword('BETWEEN', 1));
      if (negated) this.next();
      if (this.matchKeyword('IN')) {
        this.expectPunct('(');
        if (this.isKeyword('SELECT')) {
          const query = this.parseSelect();
          this.expectPunct(')');
          left = { kind: 'in_subquery', expr: left, query, negated };
        } else {
          const values: Expr[] = [];
          if (!this.matchPunct(')')) {
            do {
              values.push(this.parseExpr());
            } while (this.matchPunct(','));
            this.expectPunct(')');
          }
          left = { kind: 'in_list', expr: left, values, negated };
        }
        continue;
      }
      if (this.matchKeyword('LIKE')) {
        const pattern = this.parseConcat();
        const escape = this.matchKeyword('ESCAPE') ? this.parseConcat() : undefined;
        left = { kind: 'like', expr: left, pattern, escape, negated };
        continue;
      }
      if (this.matchKeyword('BETWEEN')) {
        const low = this.parseConcat();
        this.expectKeyword('AND');
        const high = this.parseConcat();
        left = { kind: 'between', expr: left, low, high, negated };
        continue;
      }
      const token = this.peek();
      if (
        token.kind === 'op' &&
        (token.value === '=' ||
          token.value === '!=' ||
          token.value === '<' ||
          token.value === '<=' ||
          token.value === '>' ||
          token.value === '>=')
      ) {
        this.next();
        left = {
          kind: 'binary',
          op: token.value as BinaryOp,
          left,
          right: this.parseConcat(),
        };
        continue;
      }
      break;
    }
    return left;
  }

  private parseConcat(): Expr {
    let left = this.parseAdditive();
    while (this.matchOp('||')) {
      left = { kind: 'binary', op: '||', left, right: this.parseAdditive() };
    }
    return left;
  }

  private parseAdditive(): Expr {
    let left = this.parseMultiplicative();
    for (;;) {
      if (this.matchOp('+')) {
        left = { kind: 'binary', op: '+', left, right: this.parseMultiplicative() };
      } else if (this.matchOp('-')) {
        left = { kind: 'binary', op: '-', left, right: this.parseMultiplicative() };
      } else {
        break;
      }
    }
    return left;
  }

  private parseMultiplicative(): Expr {
    let left = this.parseUnary();
    for (;;) {
      if (this.matchOp('*')) {
        left = { kind: 'binary', op: '*', left, right: this.parseUnary() };
      } else if (this.matchOp('/')) {
        left = { kind: 'binary', op: '/', left, right: this.parseUnary() };
      } else if (this.matchOp('%')) {
        left = { kind: 'binary', op: '%', left, right: this.parseUnary() };
      } else {
        break;
      }
    }
    return left;
  }

  private parseUnary(): Expr {
    if (this.matchOp('-')) {
      const operand = this.parseUnary();
      if (operand.kind === 'literal' && typeof operand.value === 'number') {
        return { kind: 'literal', value: -operand.value };
      }
      return { kind: 'unary', op: '-', operand };
    }
    if (this.matchOp('+')) {
      return { kind: 'unary', op: '+', operand: this.parseUnary() };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): Expr {
    const token = this.peek();
    if (token.kind === 'param') {
      this.next();
      return { kind: 'param', index: token.index };
    }
    if (token.kind === 'string') {
      this.next();
      return { kind: 'literal', value: token.value };
    }
    if (token.kind === 'number') {
      this.next();
      return { kind: 'literal', value: token.value };
    }
    if (this.matchKeyword('NULL')) {
      return { kind: 'literal', value: null };
    }
    if (this.matchKeyword('TRUE')) {
      return { kind: 'literal', value: 1 };
    }
    if (this.matchKeyword('FALSE')) {
      return { kind: 'literal', value: 0 };
    }
    if (this.matchKeyword('EXISTS')) {
      this.expectPunct('(');
      const query = this.parseSelect();
      this.expectPunct(')');
      return { kind: 'exists', query, negated: false };
    }
    if (this.matchKeyword('CASE')) {
      const base = this.isKeyword('WHEN') ? undefined : this.parseExpr();
      const whens: Array<{ when: Expr; then: Expr }> = [];
      while (this.matchKeyword('WHEN')) {
        const when = this.parseExpr();
        this.expectKeyword('THEN');
        const then = this.parseExpr();
        whens.push({ when, then });
      }
      const elseExpr = this.matchKeyword('ELSE') ? this.parseExpr() : undefined;
      this.expectKeyword('END');
      return { kind: 'case', base, whens, elseExpr };
    }
    if (this.matchKeyword('CAST')) {
      this.expectPunct('(');
      const expr = this.parseExpr();
      this.expectKeyword('AS');
      const targetType = this.expectIdent().value.toUpperCase();
      this.expectPunct(')');
      return { kind: 'cast', expr, targetType };
    }
    if (this.matchPunct('(')) {
      if (this.isKeyword('SELECT')) {
        const query = this.parseSelect();
        this.expectPunct(')');
        return { kind: 'subquery', query };
      }
      const inner = this.parseExpr();
      this.expectPunct(')');
      return inner;
    }
    if (token.kind === 'ident') {
      this.next();
      if (!token.quoted && this.matchPunct('(')) {
        const name = token.value.toLowerCase();
        if (!SCALAR_FUNCTIONS.has(name) && !AGGREGATE_FUNCTIONS.has(name)) {
          throw new HostedCapabilityError(`db.function:${name}`);
        }
        if (this.matchOp('*')) {
          this.expectPunct(')');
          return { kind: 'call', name, distinct: false, args: [], star: true };
        }
        const distinct = this.matchKeyword('DISTINCT');
        const args: Expr[] = [];
        if (!this.matchPunct(')')) {
          do {
            args.push(this.parseExpr());
          } while (this.matchPunct(','));
          this.expectPunct(')');
        }
        return { kind: 'call', name, distinct, args, star: false };
      }
      if (this.matchPunct('.')) {
        const column = this.expectIdent();
        return { kind: 'column', table: token.value, column: column.value, quoted: column.quoted };
      }
      return { kind: 'column', column: token.value, quoted: token.quoted };
    }
    throw new HostedCapabilityError('db.sql-unexpected-expression');
  }
}

function extractTableClauseConstraint(tokens: readonly Token[]): TableConstraintSpec | null {
  if (tokens.length === 0) return null;
  const keywordAt = (idx: number) => {
    const t = tokens[idx];
    return t && t.kind === 'ident' && !t.quoted ? t.value.toUpperCase() : null;
  };
  let start = 0;
  if (keywordAt(0) === 'CONSTRAINT') start = 2;
  if (keywordAt(start) === 'PRIMARY' && keywordAt(start + 1) === 'KEY') {
    const cols = extractParenIdents(tokens, start + 2);
    return cols.length > 0 ? { columns: cols, kind: 'primary' } : null;
  }
  if (keywordAt(start) === 'UNIQUE') {
    const cols = extractParenIdents(tokens, start + 1);
    return cols.length > 0 ? { columns: cols, kind: 'unique' } : null;
  }
  const first = tokens[0];
  if (first.kind !== 'ident') return null;
  for (let i = 1; i < tokens.length; i += 1) {
    if (keywordAt(i) === 'PRIMARY' && keywordAt(i + 1) === 'KEY') {
      return { columns: [first.value], kind: 'primary' };
    }
    if (keywordAt(i) === 'UNIQUE') {
      return { columns: [first.value], kind: 'unique' };
    }
  }
  return null;
}

function extractParenIdents(tokens: readonly Token[], startIndex: number): string[] {
  if (tokens[startIndex]?.kind !== 'punct' || tokens[startIndex]?.value !== '(') return [];
  const cols: string[] = [];
  for (let i = startIndex + 1; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t.kind === 'punct' && t.value === ')') break;
    if (t.kind === 'ident') cols.push(t.value);
  }
  return cols;
}

function defaultOutputName(expr: Expr): string {
  if (expr.kind === 'column') return expr.column;
  if (expr.kind === 'call') {
    return `${expr.name}(${expr.star ? '*' : ''})`;
  }
  return 'column';
}

export function parseSqlStatement(sql: string): SqlStatement {
  const tokens = tokenizeSql(sql);
  return new SqlParser(tokens).parseStatement();
}

export function validateInsertValueExpr(expr: Expr): void {
  switch (expr.kind) {
    case 'literal':
    case 'param':
      return;
    case 'column':
      throw new HostedCapabilityError(`db.value-expression:${expr.column}`);
    case 'unary':
      validateInsertValueExpr(expr.operand);
      return;
    case 'binary':
      validateInsertValueExpr(expr.left);
      validateInsertValueExpr(expr.right);
      return;
    case 'is_null':
      validateInsertValueExpr(expr.expr);
      return;
    case 'in_list':
      validateInsertValueExpr(expr.expr);
      expr.values.forEach(validateInsertValueExpr);
      return;
    case 'between':
      validateInsertValueExpr(expr.expr);
      validateInsertValueExpr(expr.low);
      validateInsertValueExpr(expr.high);
      return;
    case 'like':
      validateInsertValueExpr(expr.expr);
      validateInsertValueExpr(expr.pattern);
      if (expr.escape) validateInsertValueExpr(expr.escape);
      return;
    case 'case':
      if (expr.base) validateInsertValueExpr(expr.base);
      for (const item of expr.whens) {
        validateInsertValueExpr(item.when);
        validateInsertValueExpr(item.then);
      }
      if (expr.elseExpr) validateInsertValueExpr(expr.elseExpr);
      return;
    case 'call':
      expr.args.forEach(validateInsertValueExpr);
      return;
    case 'cast':
      validateInsertValueExpr(expr.expr);
      return;
    case 'subquery':
    case 'exists':
    case 'in_subquery':
      return;
  }
}

export function validateColumnScopedExpr(
  expr: Expr,
  allowedTables: ReadonlySet<string>,
  allowedBareColumns: ReadonlySet<string>,
  errorCode: string
): void {
  switch (expr.kind) {
    case 'literal':
    case 'param':
      return;
    case 'column':
      if (expr.table) {
        if (!allowedTables.has(expr.table.toLowerCase())) {
          throw new HostedCapabilityError(`${errorCode}:${expr.table}.${expr.column}`);
        }
        return;
      }
      if (!allowedBareColumns.has(expr.column.toLowerCase())) {
        throw new HostedCapabilityError(`${errorCode}:${expr.column}`);
      }
      return;
    case 'unary':
      validateColumnScopedExpr(expr.operand, allowedTables, allowedBareColumns, errorCode);
      return;
    case 'binary':
      validateColumnScopedExpr(expr.left, allowedTables, allowedBareColumns, errorCode);
      validateColumnScopedExpr(expr.right, allowedTables, allowedBareColumns, errorCode);
      return;
    case 'is_null':
      validateColumnScopedExpr(expr.expr, allowedTables, allowedBareColumns, errorCode);
      return;
    case 'in_list':
      validateColumnScopedExpr(expr.expr, allowedTables, allowedBareColumns, errorCode);
      expr.values.forEach((v) =>
        validateColumnScopedExpr(v, allowedTables, allowedBareColumns, errorCode)
      );
      return;
    case 'between':
      validateColumnScopedExpr(expr.expr, allowedTables, allowedBareColumns, errorCode);
      validateColumnScopedExpr(expr.low, allowedTables, allowedBareColumns, errorCode);
      validateColumnScopedExpr(expr.high, allowedTables, allowedBareColumns, errorCode);
      return;
    case 'like':
      validateColumnScopedExpr(expr.expr, allowedTables, allowedBareColumns, errorCode);
      validateColumnScopedExpr(expr.pattern, allowedTables, allowedBareColumns, errorCode);
      if (expr.escape) {
        validateColumnScopedExpr(expr.escape, allowedTables, allowedBareColumns, errorCode);
      }
      return;
    case 'case':
      if (expr.base)
        validateColumnScopedExpr(expr.base, allowedTables, allowedBareColumns, errorCode);
      for (const item of expr.whens) {
        validateColumnScopedExpr(item.when, allowedTables, allowedBareColumns, errorCode);
        validateColumnScopedExpr(item.then, allowedTables, allowedBareColumns, errorCode);
      }
      if (expr.elseExpr)
        validateColumnScopedExpr(expr.elseExpr, allowedTables, allowedBareColumns, errorCode);
      return;
    case 'call':
      expr.args.forEach((arg) =>
        validateColumnScopedExpr(arg, allowedTables, allowedBareColumns, errorCode)
      );
      return;
    case 'cast':
      validateColumnScopedExpr(expr.expr, allowedTables, allowedBareColumns, errorCode);
      return;
    case 'subquery':
    case 'exists':
    case 'in_subquery':
      return;
  }
}

export interface EvalSource {
  readonly alias: string;
  readonly tableName?: string;
  readonly row: SqlRow;
}

export interface EvalScope {
  readonly sources: readonly EvalSource[];
  readonly outer?: EvalScope;
}

interface EvalContext {
  readonly store: QueryTableStore;
  readonly params: readonly SqlValue[];
  readonly groupRows?: readonly EvalScope[];
}

export function isSqlTruthy(value: SqlValue): boolean {
  if (value === null || value === undefined || value === false || value === 0) return false;
  if (typeof value === 'string') return Number(value) !== 0 && value.length > 0;
  return true;
}

function normalizeSqlValue(value: SqlValue | undefined): SqlValue {
  return value === undefined ? null : value;
}

function sqlEqual(left: SqlValue, right: SqlValue): boolean {
  if (left === right) return true;
  if (typeof left === 'boolean' && typeof right === 'number') return (left ? 1 : 0) === right;
  if (typeof left === 'number' && typeof right === 'boolean') return left === (right ? 1 : 0);
  if (left instanceof Uint8Array && right instanceof Uint8Array) {
    if (left.byteLength !== right.byteLength) return false;
    for (let i = 0; i < left.byteLength; i += 1) {
      if (left[i] !== right[i]) return false;
    }
    return true;
  }
  return false;
}

function sqlTypeRank(value: SqlValue): number {
  if (value === null) return 0;
  if (typeof value === 'number' || typeof value === 'boolean') return 1;
  if (typeof value === 'string') return 2;
  return 3;
}

function sqlCompareValues(left: SqlValue, right: SqlValue): number {
  if (sqlEqual(left, right)) return 0;
  const leftRank = sqlTypeRank(left);
  const rightRank = sqlTypeRank(right);
  if (leftRank !== rightRank) return leftRank - rightRank;
  if (leftRank === 1) {
    const a = typeof left === 'boolean' ? (left ? 1 : 0) : (left as number);
    const b = typeof right === 'boolean' ? (right ? 1 : 0) : (right as number);
    return a < b ? -1 : a > b ? 1 : 0;
  }
  if (leftRank === 2) {
    return (left as string) < (right as string) ? -1 : 1;
  }
  const a = left as Uint8Array;
  const b = right as Uint8Array;
  const len = Math.min(a.byteLength, b.byteLength);
  for (let i = 0; i < len; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.byteLength - b.byteLength;
}

function toNumeric(value: SqlValue): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'string') {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

function compileLikePattern(pattern: string, escapeChar?: string): RegExp {
  let source = '^';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (escapeChar && ch === escapeChar && i + 1 < pattern.length) {
      source += escapeRegExp(pattern[i + 1]);
      i += 1;
    } else if (ch === '%') {
      source += '.*';
    } else if (ch === '_') {
      source += '.';
    } else {
      source += escapeRegExp(ch);
    }
  }
  source += '$';
  return new RegExp(source, 'isu');
}

function extractJsonPath(root: unknown, path: string): unknown {
  if (!path.startsWith('$')) return undefined;
  let current: unknown = root;
  let index = 1;
  while (index < path.length) {
    if (current === null || current === undefined) return undefined;
    const ch = path[index];
    if (ch === '.') {
      index += 1;
      let key = '';
      if (path[index] === '"') {
        index += 1;
        while (index < path.length && path[index] !== '"') {
          if (path[index] === '\\' && index + 1 < path.length) {
            key += path[index + 1];
            index += 2;
          } else {
            key += path[index];
            index += 1;
          }
        }
        if (path[index] !== '"') return undefined;
        index += 1;
      } else {
        const start = index;
        while (index < path.length && path[index] !== '.' && path[index] !== '[') index += 1;
        key = path.slice(start, index);
      }
      if (typeof current !== 'object' || Array.isArray(current)) return undefined;
      current = (current as Record<string, unknown>)[key];
    } else if (ch === '[') {
      const end = path.indexOf(']', index + 1);
      if (end < 0) return undefined;
      const rawIdx = path.slice(index + 1, end).trim();
      const idx = Number.parseInt(rawIdx, 10);
      if (!Array.isArray(current) || !Number.isSafeInteger(idx) || idx < 0) return undefined;
      current = current[idx];
      index = end + 1;
    } else {
      return undefined;
    }
  }
  return current;
}

function jsonValueToSql(value: unknown): SqlValue {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string' || typeof value === 'number') return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return JSON.stringify(value);
}

function resolveColumnInScope(
  scope: EvalScope,
  table: string | undefined,
  column: string
): SqlValue {
  let current: EvalScope | undefined = scope;
  const targetTable = table?.toLowerCase();
  while (current) {
    if (targetTable) {
      for (const source of current.sources) {
        if (source.alias.toLowerCase() === targetTable) {
          return normalizeSqlValue(getRowValue(source.row, column));
        }
      }
    } else {
      for (const source of current.sources) {
        const value = getRowValue(source.row, column);
        if (value !== undefined) return value;
      }
    }
    current = current.outer;
  }
  return null;
}

function isAggregateCall(expr: Expr): boolean {
  if (expr.kind !== 'call') return false;
  if (expr.name === 'min' || expr.name === 'max') return expr.args.length === 1;
  return AGGREGATE_FUNCTIONS.has(expr.name);
}

function containsAggregate(expr: Expr | undefined): boolean {
  if (!expr) return false;
  switch (expr.kind) {
    case 'literal':
    case 'param':
    case 'column':
    case 'subquery':
    case 'exists':
    case 'in_subquery':
      return false;
    case 'call':
      return isAggregateCall(expr) || expr.args.some(containsAggregate);
    case 'unary':
      return containsAggregate(expr.operand);
    case 'binary':
      return containsAggregate(expr.left) || containsAggregate(expr.right);
    case 'is_null':
      return containsAggregate(expr.expr);
    case 'in_list':
      return containsAggregate(expr.expr) || expr.values.some(containsAggregate);
    case 'between':
      return (
        containsAggregate(expr.expr) ||
        containsAggregate(expr.low) ||
        containsAggregate(expr.high)
      );
    case 'like':
      return (
        containsAggregate(expr.expr) ||
        containsAggregate(expr.pattern) ||
        containsAggregate(expr.escape)
      );
    case 'case':
      return (
        containsAggregate(expr.base) ||
        expr.whens.some((w) => containsAggregate(w.when) || containsAggregate(w.then)) ||
        containsAggregate(expr.elseExpr)
      );
    case 'cast':
      return containsAggregate(expr.expr);
  }
}

function distinctValueKey(value: SqlValue): string {
  if (value === null) return 'null';
  if (typeof value === 'number') return `n:${value}`;
  if (typeof value === 'boolean') return `n:${value ? 1 : 0}`;
  if (typeof value === 'string') return `s:${value}`;
  return `b:${Array.from(value).join(',')}`;
}

export function evaluateExpr(expr: Expr, scope: EvalScope, ctx: EvalContext): SqlValue {
  switch (expr.kind) {
    case 'literal':
      return expr.value;
    case 'param':
      return normalizeSqlValue(ctx.params[expr.index]);
    case 'column':
      return resolveColumnInScope(scope, expr.table, expr.column);
    case 'unary': {
      const value = evaluateExpr(expr.operand, scope, ctx);
      if (value === null) return null;
      if (expr.op === 'NOT') return isSqlTruthy(value) ? 0 : 1;
      if (expr.op === '-') return -toNumeric(value);
      return toNumeric(value);
    }
    case 'binary': {
      if (expr.op === 'AND') {
        const left = evaluateExpr(expr.left, scope, ctx);
        if (left !== null && !isSqlTruthy(left)) return 0;
        const right = evaluateExpr(expr.right, scope, ctx);
        if (right !== null && !isSqlTruthy(right)) return 0;
        if (left === null || right === null) return null;
        return 1;
      }
      if (expr.op === 'OR') {
        const left = evaluateExpr(expr.left, scope, ctx);
        if (left !== null && isSqlTruthy(left)) return 1;
        const right = evaluateExpr(expr.right, scope, ctx);
        if (right !== null && isSqlTruthy(right)) return 1;
        if (left === null || right === null) return null;
        return 0;
      }
      const left = evaluateExpr(expr.left, scope, ctx);
      const right = evaluateExpr(expr.right, scope, ctx);
      if (expr.op === 'IS') return sqlEqual(left, right) ? 1 : 0;
      if (expr.op === 'IS NOT') return sqlEqual(left, right) ? 0 : 1;
      if (left === null || right === null) return null;
      switch (expr.op) {
        case '=':
          return sqlEqual(left, right) ? 1 : 0;
        case '!=':
          return sqlEqual(left, right) ? 0 : 1;
        case '<':
          return sqlCompareValues(left, right) < 0 ? 1 : 0;
        case '<=':
          return sqlCompareValues(left, right) <= 0 ? 1 : 0;
        case '>':
          return sqlCompareValues(left, right) > 0 ? 1 : 0;
        case '>=':
          return sqlCompareValues(left, right) >= 0 ? 1 : 0;
        case '||':
          return `${String(left)}${String(right)}`;
        case '+':
          return toNumeric(left) + toNumeric(right);
        case '-':
          return toNumeric(left) - toNumeric(right);
        case '*':
          return toNumeric(left) * toNumeric(right);
        case '/': {
          const denom = toNumeric(right);
          return denom === 0 ? null : toNumeric(left) / denom;
        }
        case '%': {
          const denom = toNumeric(right);
          return denom === 0 ? null : toNumeric(left) % denom;
        }
      }
    }
    case 'is_null': {
      const value = evaluateExpr(expr.expr, scope, ctx);
      const isNull = value === null;
      return (expr.negated ? !isNull : isNull) ? 1 : 0;
    }
    case 'in_list': {
      const left = evaluateExpr(expr.expr, scope, ctx);
      if (expr.values.length === 0) return expr.negated ? 1 : 0;
      if (left === null) return null;
      let sawNull = false;
      for (const item of expr.values) {
        const value = evaluateExpr(item, scope, ctx);
        if (value === null) {
          sawNull = true;
          continue;
        }
        if (sqlEqual(left, value)) return expr.negated ? 0 : 1;
      }
      if (sawNull) return null;
      return expr.negated ? 1 : 0;
    }
    case 'in_subquery': {
      const left = evaluateExpr(expr.expr, scope, ctx);
      const subRows = evaluateSelect(expr.query, ctx.store, ctx.params, scope);
      if (subRows.length === 0) return expr.negated ? 1 : 0;
      if (left === null) return null;
      let sawNull = false;
      for (const row of subRows) {
        const firstKey = Object.keys(row)[0];
        const value = firstKey === undefined ? null : normalizeSqlValue(row[firstKey]);
        if (value === null) {
          sawNull = true;
          continue;
        }
        if (sqlEqual(left, value)) return expr.negated ? 0 : 1;
      }
      if (sawNull) return null;
      return expr.negated ? 1 : 0;
    }
    case 'between': {
      const value = evaluateExpr(expr.expr, scope, ctx);
      const low = evaluateExpr(expr.low, scope, ctx);
      const high = evaluateExpr(expr.high, scope, ctx);
      if (value === null || low === null || high === null) return null;
      const inRange = sqlCompareValues(value, low) >= 0 && sqlCompareValues(value, high) <= 0;
      return (expr.negated ? !inRange : inRange) ? 1 : 0;
    }
    case 'like': {
      const value = evaluateExpr(expr.expr, scope, ctx);
      const pattern = evaluateExpr(expr.pattern, scope, ctx);
      const escapeVal = expr.escape ? evaluateExpr(expr.escape, scope, ctx) : undefined;
      if (value === null || pattern === null || escapeVal === null) return null;
      const escapeChar = typeof escapeVal === 'string' && escapeVal.length > 0 ? escapeVal[0] : undefined;
      const matched = compileLikePattern(String(pattern), escapeChar).test(String(value));
      return (expr.negated ? !matched : matched) ? 1 : 0;
    }
    case 'exists': {
      const subRows = evaluateSelect(expr.query, ctx.store, ctx.params, scope);
      const exists = subRows.length > 0;
      return (expr.negated ? !exists : exists) ? 1 : 0;
    }
    case 'subquery': {
      const subRows = evaluateSelect(expr.query, ctx.store, ctx.params, scope);
      if (subRows.length === 0) return null;
      const firstRow = subRows[0];
      const firstKey = Object.keys(firstRow)[0];
      return firstKey === undefined ? null : normalizeSqlValue(firstRow[firstKey]);
    }
    case 'case': {
      if (expr.base) {
        const baseVal = evaluateExpr(expr.base, scope, ctx);
        for (const item of expr.whens) {
          const whenVal = evaluateExpr(item.when, scope, ctx);
          if (baseVal !== null && whenVal !== null && sqlEqual(baseVal, whenVal)) {
            return evaluateExpr(item.then, scope, ctx);
          }
        }
      } else {
        for (const item of expr.whens) {
          if (isSqlTruthy(evaluateExpr(item.when, scope, ctx))) {
            return evaluateExpr(item.then, scope, ctx);
          }
        }
      }
      return expr.elseExpr ? evaluateExpr(expr.elseExpr, scope, ctx) : null;
    }
    case 'cast': {
      const value = evaluateExpr(expr.expr, scope, ctx);
      if (value === null) return null;
      if (expr.targetType.includes('INT')) return Math.trunc(toNumeric(value));
      if (expr.targetType.includes('REAL') || expr.targetType.includes('NUM') || expr.targetType.includes('FLOAT')) {
        return toNumeric(value);
      }
      return String(value);
    }
    case 'call': {
      if (isAggregateCall(expr)) {
        return evaluateAggregate(expr, ctx);
      }
      return evaluateScalarCall(expr, scope, ctx);
    }
  }
}

function evaluateAggregate(
  expr: Extract<Expr, { kind: 'call' }>,
  ctx: EvalContext
): SqlValue {
  const rows = ctx.groupRows ?? [];
  if (expr.name === 'count') {
    if (expr.star) return rows.length;
    const arg = expr.args[0];
    if (!arg) return 0;
    const seen = expr.distinct ? new Set<string>() : null;
    let count = 0;
    for (const rowScope of rows) {
      const val = evaluateExpr(arg, rowScope, { store: ctx.store, params: ctx.params });
      if (val === null) continue;
      if (seen) {
        const key = distinctValueKey(val);
        if (seen.has(key)) continue;
        seen.add(key);
      }
      count += 1;
    }
    return count;
  }
  const arg = expr.args[0];
  if (!arg) return null;
  const values: SqlValue[] = [];
  const seen = expr.distinct ? new Set<string>() : null;
  for (const rowScope of rows) {
    const val = evaluateExpr(arg, rowScope, { store: ctx.store, params: ctx.params });
    if (val === null) continue;
    if (seen) {
      const key = distinctValueKey(val);
      if (seen.has(key)) continue;
      seen.add(key);
    }
    values.push(val);
  }
  if (values.length === 0) return null;
  switch (expr.name) {
    case 'sum':
      return values.reduce<number>((sum, value) => sum + toNumeric(value), 0);
    case 'avg':
      return values.reduce<number>((sum, value) => sum + toNumeric(value), 0) / values.length;
    case 'min':
      return values.reduce((best, value) => (sqlCompareValues(value, best) < 0 ? value : best));
    case 'max':
      return values.reduce((best, value) => (sqlCompareValues(value, best) > 0 ? value : best));
    case 'group_concat': {
      const sepExpr = expr.args[1];
      const sep = sepExpr
        ? String(evaluateExpr(sepExpr, rows[0] ?? { sources: [] }, { store: ctx.store, params: ctx.params }) ?? ',')
        : ',';
      return values.map((v) => String(v)).join(sep);
    }
    default:
      throw new HostedCapabilityError(`db.function:${expr.name}`);
  }
}

function evaluateScalarCall(
  expr: Extract<Expr, { kind: 'call' }>,
  scope: EvalScope,
  ctx: EvalContext
): SqlValue {
  const args = expr.args.map((arg) => evaluateExpr(arg, scope, ctx));
  switch (expr.name) {
    case 'json_valid': {
      const val = args[0];
      if (val === null || val === undefined) return null;
      if (typeof val !== 'string') return 0;
      try {
        JSON.parse(val);
        return 1;
      } catch {
        return 0;
      }
    }
    case 'json_extract': {
      const raw = args[0];
      if (raw === null || raw === undefined || typeof raw !== 'string') return null;
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return null;
      }
      if (args.length <= 1) return null;
      if (args.length === 2) {
        const path = args[1];
        if (typeof path !== 'string') return null;
        return jsonValueToSql(extractJsonPath(parsed, path));
      }
      const extracted = args.slice(1).map((path) => {
        if (typeof path !== 'string') return null;
        const val = extractJsonPath(parsed, path);
        return val === undefined ? null : val;
      });
      return JSON.stringify(extracted);
    }
    case 'coalesce':
    case 'ifnull': {
      for (const value of args) {
        if (value !== null) return value;
      }
      return null;
    }
    case 'nullif': {
      const [left, right] = args;
      if (left === null) return null;
      if (right !== null && sqlEqual(left, right)) return null;
      return left;
    }
    case 'lower':
      return args[0] === null ? null : String(args[0]).toLowerCase();
    case 'upper':
      return args[0] === null ? null : String(args[0]).toUpperCase();
    case 'trim':
      return args[0] === null ? null : String(args[0]).trim();
    case 'ltrim':
      return args[0] === null ? null : String(args[0]).trimStart();
    case 'rtrim':
      return args[0] === null ? null : String(args[0]).trimEnd();
    case 'length': {
      const val = args[0];
      if (val === null) return null;
      return val instanceof Uint8Array ? val.byteLength : String(val).length;
    }
    case 'substr':
    case 'substring': {
      const val = args[0];
      if (val === null || args[1] === null) return null;
      const text = String(val);
      const startArg = Math.trunc(toNumeric(args[1]));
      const start = startArg > 0 ? startArg - 1 : Math.max(0, text.length + startArg);
      if (args[2] === undefined) return text.slice(start);
      if (args[2] === null) return null;
      const len = Math.max(0, Math.trunc(toNumeric(args[2])));
      return text.slice(start, start + len);
    }
    case 'instr': {
      if (args[0] === null || args[1] === null) return null;
      const idx = String(args[0]).indexOf(String(args[1]));
      return idx < 0 ? 0 : idx + 1;
    }
    case 'replace': {
      if (args[0] === null || args[1] === null || args[2] === null) return null;
      const needle = String(args[1]);
      if (!needle) return String(args[0]);
      return String(args[0]).split(needle).join(String(args[2]));
    }
    case 'abs':
      return args[0] === null ? null : Math.abs(toNumeric(args[0]));
    case 'typeof': {
      const val = args[0];
      if (val === null) return 'null';
      if (typeof val === 'number' || typeof val === 'boolean') {
        return Number.isInteger(Number(val)) ? 'integer' : 'real';
      }
      if (typeof val === 'string') return 'text';
      return 'blob';
    }
    case 'min': {
      if (args.some((v) => v === null)) return null;
      return args.reduce((best, value) => (sqlCompareValues(value, best) < 0 ? value : best));
    }
    case 'max': {
      if (args.some((v) => v === null)) return null;
      return args.reduce((best, value) => (sqlCompareValues(value, best) > 0 ? value : best));
    }
    default:
      throw new HostedCapabilityError(`db.function:${expr.name}`);
  }
}

function findIndexEqualityHint(
  expr: Expr | undefined,
  targetAlias: string,
  scope: EvalScope,
  ctx: EvalContext
): { column: string; value: SqlValue } | null {
  if (!expr) return null;
  if (expr.kind === 'binary' && expr.op === 'AND') {
    return (
      findIndexEqualityHint(expr.left, targetAlias, scope, ctx) ??
      findIndexEqualityHint(expr.right, targetAlias, scope, ctx)
    );
  }
  if (expr.kind !== 'binary' || expr.op !== '=') return null;
  const targetLower = targetAlias.toLowerCase();
  const matchesTarget = (node: Expr): string | null => {
    if (node.kind !== 'column') return null;
    if (!node.table) return node.column;
    return node.table.toLowerCase() === targetLower ? node.column : null;
  };
  const referencesTarget = (node: Expr): boolean => {
    switch (node.kind) {
      case 'column':
        return !node.table || node.table.toLowerCase() === targetLower;
      case 'literal':
      case 'param':
        return false;
      default:
        return true;
    }
  };
  const leftCol = matchesTarget(expr.left);
  if (leftCol && !referencesTarget(expr.right)) {
    return { column: leftCol, value: evaluateExpr(expr.right, scope, ctx) };
  }
  const rightCol = matchesTarget(expr.right);
  if (rightCol && !referencesTarget(expr.left)) {
    return { column: rightCol, value: evaluateExpr(expr.left, scope, ctx) };
  }
  return null;
}

function resolveTableRefRows(
  ref: TableRef,
  store: QueryTableStore,
  params: readonly SqlValue[],
  outerScope: EvalScope | undefined,
  hintExpr?: Expr,
  hintScope?: EvalScope
): readonly SqlRow[] {
  if (ref.kind === 'subquery') {
    return evaluateSelect(ref.query, store, params, outerScope);
  }
  if (store.lookupUnique && hintExpr) {
    const hint = findIndexEqualityHint(
      hintExpr,
      ref.alias,
      hintScope ?? { sources: [], outer: outerScope },
      { store, params }
    );
    if (hint && hint.value !== null) {
      const indexed = store.lookupUnique(ref.name, hint.column, hint.value);
      if (indexed !== undefined) return indexed;
    }
  }
  return store.getRows(ref.name);
}

function projectScopeRow(
  columns: readonly SelectItem[],
  scope: EvalScope,
  ctx: EvalContext
): SqlRow {
  const output: SqlRow = {};
  for (const item of columns) {
    if (item.kind === 'star') {
      if (item.table) {
        const target = item.table.toLowerCase();
        const source = scope.sources.find((candidate) => candidate.alias.toLowerCase() === target);
        if (source) {
          for (const [key, value] of Object.entries(source.row)) {
            output[key] = value;
          }
        }
      } else {
        for (const source of scope.sources) {
          for (const [key, value] of Object.entries(source.row)) {
            output[key] = value;
          }
        }
      }
    } else {
      output[item.outputName] = evaluateExpr(item.expr, scope, ctx);
    }
  }
  return output;
}

function compareOrderTerms(
  leftScope: EvalScope,
  rightScope: EvalScope,
  leftGroup: readonly EvalScope[] | undefined,
  rightGroup: readonly EvalScope[] | undefined,
  orderBy: readonly OrderByItem[],
  store: QueryTableStore,
  params: readonly SqlValue[]
): number {
  for (const term of orderBy) {
    const leftVal = evaluateExpr(term.expr, leftScope, { store, params, groupRows: leftGroup });
    const rightVal = evaluateExpr(term.expr, rightScope, { store, params, groupRows: rightGroup });
    if (sqlEqual(leftVal, rightVal)) continue;
    if (leftVal === null || rightVal === null) {
      const nullsFirst = term.nulls ? term.nulls === 'FIRST' : term.direction === 'ASC';
      if (leftVal === null) return nullsFirst ? -1 : 1;
      return nullsFirst ? 1 : -1;
    }
    const cmp = sqlCompareValues(leftVal, rightVal);
    if (cmp !== 0) return term.direction === 'DESC' ? -cmp : cmp;
  }
  return 0;
}

function rowSignature(row: SqlRow): string {
  return JSON.stringify(
    Object.values(row).map((value) => distinctValueKey(normalizeSqlValue(value)))
  );
}

function alignCompoundRow(row: SqlRow, targetColumns: readonly string[]): SqlRow {
  const sourceValues = Object.values(row);
  if (targetColumns.length === 0 || targetColumns.length !== sourceValues.length) return row;
  const aligned: SqlRow = {};
  for (let i = 0; i < targetColumns.length; i += 1) {
    aligned[targetColumns[i]] = sourceValues[i];
  }
  return aligned;
}

function evaluateSelectCore(
  stmt: SelectStmt,
  store: QueryTableStore,
  params: readonly SqlValue[],
  outerScope?: EvalScope
): Array<{ row: SqlRow; scope: EvalScope; group?: readonly EvalScope[] }> {
  let scopes: EvalScope[];
  if (!stmt.from) {
    scopes = [{ sources: [], outer: outerScope }];
  } else {
    const baseRows = resolveTableRefRows(
      stmt.from,
      store,
      params,
      outerScope,
      stmt.joins.length === 0 ? stmt.where : undefined
    );
    const tableName = stmt.from.kind === 'table' ? stmt.from.name : undefined;
    scopes = baseRows.map((row) => ({
      sources: [{ alias: stmt.from!.alias, tableName, row }],
      outer: outerScope,
    }));

    for (const join of stmt.joins) {
      const nextScopes: EvalScope[] = [];
      const joinTableName = join.table.kind === 'table' ? join.table.name : undefined;
      for (const leftScope of scopes) {
        const rightRows = resolveTableRefRows(
          join.table,
          store,
          params,
          outerScope,
          join.on,
          leftScope
        );
        let matchedAny = false;
        for (const rightRow of rightRows) {
          const combined: EvalScope = {
            sources: [
              ...leftScope.sources,
              { alias: join.table.alias, tableName: joinTableName, row: rightRow },
            ],
            outer: outerScope,
          };
          if (!join.on || isSqlTruthy(evaluateExpr(join.on, combined, { store, params }))) {
            matchedAny = true;
            nextScopes.push(combined);
          }
        }
        if (join.kind === 'left' && !matchedAny) {
          nextScopes.push({
            sources: [
              ...leftScope.sources,
              { alias: join.table.alias, tableName: joinTableName, row: {} },
            ],
            outer: outerScope,
          });
        }
      }
      scopes = nextScopes;
    }
  }

  if (stmt.where) {
    scopes = scopes.filter((scope) =>
      isSqlTruthy(evaluateExpr(stmt.where!, scope, { store, params }))
    );
  }

  const hasAggregates =
    stmt.groupBy.length > 0 ||
    stmt.columns.some((col) => col.kind === 'expr' && containsAggregate(col.expr)) ||
    containsAggregate(stmt.having);

  let entries: Array<{ row: SqlRow; scope: EvalScope; group?: readonly EvalScope[] }>;
  if (hasAggregates) {
    const groups = new Map<string, EvalScope[]>();
    if (stmt.groupBy.length === 0) {
      groups.set('__all', scopes);
    } else {
      for (const scope of scopes) {
        const keyParts = stmt.groupBy.map((expr) =>
          distinctValueKey(evaluateExpr(expr, scope, { store, params }))
        );
        const key = JSON.stringify(keyParts);
        const bucket = groups.get(key);
        if (bucket) bucket.push(scope);
        else groups.set(key, [scope]);
      }
    }
    entries = [];
    for (const groupRows of groups.values()) {
      const representative = groupRows[0] ?? { sources: [], outer: outerScope };
      const ctx: EvalContext = { store, params, groupRows };
      if (stmt.having && !isSqlTruthy(evaluateExpr(stmt.having, representative, ctx))) {
        continue;
      }
      const projected = projectScopeRow(stmt.columns, representative, ctx);
      entries.push({
        row: projected,
        scope: {
          sources: [...representative.sources, { alias: '__projected', row: projected }],
          outer: outerScope,
        },
        group: groupRows,
      });
    }
  } else {
    entries = scopes.map((scope) => {
      const projected = projectScopeRow(stmt.columns, scope, { store, params });
      return {
        row: projected,
        scope: {
          sources: [...scope.sources, { alias: '__projected', row: projected }],
          outer: outerScope,
        },
      };
    });
  }

  if (stmt.distinct) {
    const seen = new Set<string>();
    entries = entries.filter(({ row }) => {
      const sig = rowSignature(row);
      if (seen.has(sig)) return false;
      seen.add(sig);
      return true;
    });
  }

  return entries;
}

export function evaluateSelect(
  stmt: SelectStmt,
  store: QueryTableStore,
  params: readonly SqlValue[],
  outerScope?: EvalScope
): SqlRow[] {
  let entries = evaluateSelectCore(stmt, store, params, outerScope);

  if (stmt.compounds && stmt.compounds.length > 0) {
    const leftColumnNames = stmt.columns.every((col) => col.kind === 'expr')
      ? stmt.columns.map((col) => (col as Extract<SelectItem, { kind: 'expr' }>).outputName)
      : entries[0]
        ? Object.keys(entries[0].row)
        : [];
    let combinedRows = entries.map((entry) => entry.row);
    for (const branch of stmt.compounds) {
      const rightRows = evaluateSelectCore(branch.query, store, params, outerScope).map((entry) =>
        alignCompoundRow(entry.row, leftColumnNames)
      );
      if (branch.op === 'UNION ALL') {
        combinedRows = [...combinedRows, ...rightRows];
      } else if (branch.op === 'UNION') {
        const seen = new Set<string>();
        const next: SqlRow[] = [];
        for (const row of [...combinedRows, ...rightRows]) {
          const sig = rowSignature(row);
          if (seen.has(sig)) continue;
          seen.add(sig);
          next.push(row);
        }
        combinedRows = next;
      } else if (branch.op === 'INTERSECT') {
        const rightSet = new Set(rightRows.map(rowSignature));
        const seen = new Set<string>();
        combinedRows = combinedRows.filter((row) => {
          const sig = rowSignature(row);
          if (!rightSet.has(sig) || seen.has(sig)) return false;
          seen.add(sig);
          return true;
        });
      } else if (branch.op === 'EXCEPT') {
        const rightSet = new Set(rightRows.map(rowSignature));
        const seen = new Set<string>();
        combinedRows = combinedRows.filter((row) => {
          const sig = rowSignature(row);
          if (rightSet.has(sig) || seen.has(sig)) return false;
          seen.add(sig);
          return true;
        });
      }
    }
    entries = combinedRows.map((row) => ({
      row,
      scope: { sources: [{ alias: '__projected', row }], outer: outerScope },
    }));
  }

  if (stmt.orderBy.length > 0) {
    entries = [...entries].sort((a, b) =>
      compareOrderTerms(a.scope, b.scope, a.group, b.group, stmt.orderBy, store, params)
    );
  }

  let rows = entries.map((entry) => entry.row);
  if (stmt.limit !== undefined) {
    const limitVal = evaluateExpr(stmt.limit, { sources: [], outer: outerScope }, { store, params });
    const limit = Math.trunc(toNumeric(limitVal));
    const offsetVal =
      stmt.offset !== undefined
        ? evaluateExpr(stmt.offset, { sources: [], outer: outerScope }, { store, params })
        : 0;
    const offset = Math.max(0, Math.trunc(toNumeric(offsetVal)));
    if (limit >= 0) {
      rows = rows.slice(offset, offset + limit);
    } else if (offset > 0) {
      rows = rows.slice(offset);
    }
  }
  return rows;
}
