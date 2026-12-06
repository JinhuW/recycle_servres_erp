// erp:sql: one read-only SQL query at a time, for the questions no read tool
// answers. Manager-only, and unticked by default on the consent page.
//
// The walls, strongest first:
//   1. The query runs as mcp_reader (SET LOCAL ROLE), which holds SELECT on an
//      allowlist of tables and columns (migration 0295) and nothing else.
//   2. The transaction is READ ONLY, has a 10 s statement timeout, and is
//      always rolled back, so even a session-level setting a query manages to
//      change dies with it.
//   3. The query is sent alone over the extended protocol, which refuses a
//      second statement, wrapped as SELECT * FROM (<q>) AS q LIMIT 2001, which
//      refuses anything but a query.
//   4. A lexical first filter (checkQuery): one statement, no comments,
//      balanced parentheses, a query keyword first, and none of the functions
//      below.
//
// Why 4 also names functions: the app's session user is a superuser in prod
// (Railway's postgres) and in the tests. SET ROLE only changes current_user,
// so set_config('role', …) or set_config('session_authorization', …) inside
// the query could switch back to the superuser, and a function that runs SQL
// from a string (query_to_xml, ts_stat) would then read any table. Those are
// refused by name, and the identity is checked again after the query runs.

import type postgres from 'postgres';
import type { Sql } from 'postgres';
import { log } from '../../lib/log';

const sqlLog = log.child({ module: 'mcp-sql' });

export const SQL_ROLE = 'mcp_reader';
export const ROW_CAP = 2000;
const TIMEOUT = '10s';
const MAX_QUERY_CHARS = 20_000;
// What one answer may carry, measured as JSON. A wide jsonb column times 2000
// rows would otherwise be megabytes the model can't use.
const MAX_RESULT_CHARS = 1_000_000;

export const NOT_SET_UP = 'the read-only role is not set up on this database';

const READ_ONLY = { readOnlyHint: true, openWorldHint: false } as const;

export const SQL_TOOL_DEFS = [
  {
    name: 'erp_sql_query',
    description:
      'Read-only. Run ONE SQL query (PostgreSQL) against the ERP database and get the rows back, for questions ' +
      'no other tool answers. Call get_erp_schema first: the query runs as a restricted role that can read only ' +
      'the tables and columns listed there (sign-in data, keys, settings, files and credentials are not readable). ' +
      'On a table marked selectStar false, name the columns: SELECT * is refused there. ' +
      'Rules: a single SELECT, WITH, VALUES or TABLE query; no comments; no second statement; it runs in a ' +
      'read-only transaction with a 10 second timeout; at most 2000 rows come back (truncated is true when there ' +
      'were more, or when the rows passed about 1 MB of JSON), so aggregate or add your own LIMIT. ' +
      'Functions that change settings or run SQL from a string (set_config, query_to_xml, ts_stat, dblink, ' +
      'pg_read_file, advisory locks and similar) are refused. ' +
      'Returns { columns: [{ name, type }], rows: [[value, …], …] in column order, rowCount, truncated }. ' +
      'Money: order_lines.unit_cost, orders.total_cost and sell_order_lines.unit_price are USD; ' +
      'accounting_entries.amount and bank_transactions.amount are in their row\'s currency column, and ' +
      'accounting_entries.amount_cny is RMB. For profit, cost and commission use ' +
      'get_dashboard or get_accounting_summary instead: their numbers apply rules raw rows do not. ' +
      'Requires the erp:sql scope.',
    inputSchema: {
      type: 'object',
      properties: {
        sql: { type: 'string', maxLength: MAX_QUERY_CHARS, description: 'one PostgreSQL query, e.g. SELECT status, count(*) FROM sell_orders GROUP BY 1' },
      },
      required: ['sql'],
      additionalProperties: false,
    },
    annotations: { title: 'Run a read-only SQL query', ...READ_ONLY },
  },
  {
    name: 'get_erp_schema',
    description:
      'Read-only. List the tables, views and columns erp_sql_query can read, with each column\'s type, whether ' +
      'it may be NULL and its comment where the database has one. Returns { tables: [{ name, kind (table | view), ' +
      'selectStar (false when only some columns are readable, so SELECT * fails), comment, columns: [{ name, ' +
      'type, nullable, comment }] }] }. Tables not listed (sign-in, OAuth, keys, settings, files, migrations) ' +
      'cannot be read. docs/DATABASE.md in the ERP repo describes every column. Requires the erp:sql scope.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: 'ERP database schema', ...READ_ONLY },
  },
];

// Refused anywhere in the text, string literals included, since a literal is
// how query_to_xml and ts_stat take their SQL. Identifiers can't be spelled
// another way once U& escapes are refused: unquoted ones fold to lower case,
// and a quoted one still contains the name.
const DENIED_FUNCTIONS = new RegExp(
  '\\b(' + [
    'set_config',
    'query_to_xml\\w*', 'query_to_xmlschema', 'cursor_to_xml\\w*', 'table_to_xml\\w*', 'schema_to_xml\\w*',
    'database_to_xml\\w*', 'ts_stat', 'ts_rewrite',
    'dblink\\w*', 'lo_\\w+', 'pg_read_\\w+', 'pg_ls_\\w+', 'pg_stat_file', 'pg_file_\\w+',
    'pg_advisory\\w*', 'pg_try_advisory\\w*', 'pg_notify', 'pg_terminate_backend', 'pg_cancel_backend',
    'pg_reload_conf', 'pg_rotate_logfile', 'pg_logical_\\w+', 'pg_\\w*replication\\w*',
  ].join('|') + ')\\b',
  'i',
);

const IDENT_CHAR = /[A-Za-z0-9_$]/;

// Scan the query the way PostgreSQL's lexer splits it: string literals (with
// E'' backslash escapes), quoted identifiers, dollar quotes and comments. Only
// what lies outside them counts for parentheses and semicolons. Returns the
// query with its trailing semicolon(s) cut, or throws why it is refused.
export function checkQuery(raw: unknown): string {
  if (typeof raw !== 'string' || raw.trim() === '') throw new Error('sql is required: one SELECT query');
  if (raw.length > MAX_QUERY_CHARS) throw new Error(`the query is longer than ${MAX_QUERY_CHARS} characters`);
  if (/\bu&/i.test(raw)) throw new Error('U& escaped identifiers and strings are not accepted');
  const denied = raw.match(DENIED_FUNCTIONS);
  if (denied) throw new Error(`${denied[1]} is not allowed in erp_sql_query`);

  const s = raw;
  let depth = 0;
  let firstSemicolon = -1;
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    const prev = i > 0 ? s[i - 1] : '';
    if (firstSemicolon >= 0 && c !== ';' && !/\s/.test(c)) {
      throw new Error('send one statement only: nothing may follow a semicolon');
    }
    if (c === "'") {
      const escapes = (prev === 'e' || prev === 'E') && !(i > 1 && IDENT_CHAR.test(s[i - 2]));
      i++;
      for (;;) {
        if (i >= s.length) throw new Error('unterminated string literal');
        if (escapes && s[i] === '\\') { i += 2; continue; }
        if (s[i] === "'") {
          if (s[i + 1] === "'") { i += 2; continue; }
          break;
        }
        i++;
      }
      i++;
      continue;
    }
    if (c === '"') {
      i++;
      for (;;) {
        if (i >= s.length) throw new Error('unterminated quoted identifier');
        if (s[i] === '"') {
          if (s[i + 1] === '"') { i += 2; continue; }
          break;
        }
        i++;
      }
      i++;
      continue;
    }
    if (c === '$' && !IDENT_CHAR.test(prev)) {
      const tag = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(s.slice(i));
      if (tag) {
        const end = s.indexOf(tag[0], i + tag[0].length);
        if (end < 0) throw new Error('unterminated dollar-quoted string');
        i = end + tag[0].length;
        continue;
      }
    }
    if ((c === '-' && s[i + 1] === '-') || (c === '/' && s[i + 1] === '*')) {
      throw new Error('remove the SQL comments (-- and /* */): they are not accepted');
    }
    if (c === ';' && firstSemicolon < 0) firstSemicolon = i;
    if (c === '(') depth++;
    if (c === ')' && --depth < 0) throw new Error('unbalanced parentheses: a ) closes nothing');
    i++;
  }
  if (depth !== 0) throw new Error('unbalanced parentheses: a ( is never closed');
  const query = (firstSemicolon >= 0 ? s.slice(0, firstSemicolon) : s).trim();
  if (!/^[\s(]*(select|with|values|table)\b/i.test(query)) {
    throw new Error('only a query is accepted: start with SELECT, WITH, VALUES or TABLE');
  }
  return query;
}

// The newline before the closing parenthesis is belt and braces: comments are
// refused already, but a -- that got through could not reach the wrapper.
export const wrapQuery = (query: string) => `SELECT * FROM (\n${query}\n) AS q LIMIT ${ROW_CAP + 1}`;

const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;

async function roleExists(sql: Sql, role: string): Promise<boolean> {
  return (await sql`SELECT 1 FROM pg_roles WHERE rolname = ${role}`).length > 0;
}

function jsonValue(v: unknown): unknown {
  if (Buffer.isBuffer(v)) return `\\x${v.toString('hex')}`;
  if (Array.isArray(v)) return v.map(jsonValue);
  return v;
}

export type SqlResult = {
  columns: { name: string; type: string }[];
  rows: unknown[][];
  rowCount: number;
  truncated: boolean;
};

// Thrown to roll the transaction back once the rows are in hand.
class Rollback extends Error {
  constructor(readonly result: SqlResult) { super('rollback'); }
}

// `role` is for the tests, which point it at a role that doesn't exist.
export async function runErpSql(sql: Sql, rawQuery: unknown, opts: { role?: string } = {}): Promise<SqlResult> {
  return execReadOnly(sql, wrapQuery(checkQuery(rawQuery)), opts.role ?? SQL_ROLE);
}

// postgres.js types leave `simple` out of UnsafeQueryOptions, but unsafe()
// reads it: false sends the text over the extended protocol, which refuses a
// second statement. unsafe() with no parameters would otherwise use the simple
// protocol, which runs as many statements as it is given.
const EXTENDED_PROTOCOL = { simple: false } as unknown as postgres.UnsafeQueryOptions;

// Walls 1 to 3 without the lexical filter. Exported so the tests can show they
// hold on their own; everything else goes through runErpSql.
export async function execReadOnly(sql: Sql, wrapped: string, role: string): Promise<SqlResult> {
  if (!(await roleExists(sql, role))) throw new Error(NOT_SET_UP);
  try {
    await sql.begin(async (tx: postgres.TransactionSql) => {
      await tx.unsafe('SET TRANSACTION READ ONLY');
      await tx.unsafe(`SET LOCAL statement_timeout = '${TIMEOUT}'`);
      const [{ su }] = await tx<{ su: string }[]>`SELECT session_user AS su`;
      try {
        await tx.unsafe(`SET LOCAL ROLE ${quoteIdent(role)}`);
      } catch (e) {
        throw notSetUpOr(e);
      }
      const res = await tx.unsafe(wrapped, [], EXTENDED_PROTOCOL).values();
      const [who] = await tx<{ cu: string; su: string }[]>`SELECT current_user AS cu, session_user AS su`;
      if (who.cu !== role || who.su !== su) throw new Error('the query changed the role it runs as, so its rows were discarded');

      const cols = (res as any).columns as { name: string; type: number }[];
      const oids = [...new Set(cols.map(c => c.type))];
      const typeRows = oids.length
        ? await tx<{ oid: number; name: string }[]>`
            SELECT oid::int AS oid, format_type(oid, NULL) AS name FROM pg_type WHERE oid = ANY(${oids}::oid[])`
        : [];
      const typeName = new Map(typeRows.map(t => [t.oid, t.name]));

      const all = res as unknown as unknown[][];
      let truncated = all.length > ROW_CAP;
      const rows: unknown[][] = [];
      let size = 0;
      for (const row of all.slice(0, ROW_CAP)) {
        const out = row.map(jsonValue);
        size += JSON.stringify(out).length + 1;
        if (size > MAX_RESULT_CHARS && rows.length > 0) { truncated = true; break; }
        rows.push(out);
      }
      throw new Rollback({
        columns: cols.map(c => ({ name: c.name, type: typeName.get(c.type) ?? String(c.type) })),
        rows,
        rowCount: rows.length,
        truncated,
      });
    });
  } catch (e) {
    if (e instanceof Rollback) return e.result;
    throw explain(e);
  }
  throw new Error('the query returned nothing');
}

function notSetUpOr(e: unknown): unknown {
  // 42501: may not SET ROLE to it; 22023 / 42704: no such role.
  const code = (e as { code?: string })?.code;
  return code === '42501' || code === '22023' || code === '42704' ? new Error(NOT_SET_UP) : e;
}

function explain(e: unknown): unknown {
  const err = e as { code?: string; message?: string };
  if (err?.code === '57014') return new Error(`the query ran past the ${TIMEOUT} limit and was cancelled; narrow it or aggregate`);
  if (err?.code === '42501' && err.message && !err.message.includes('set role')) {
    return new Error(`${err.message}: erp_sql_query reads only what get_erp_schema lists (name the columns where selectStar is false)`);
  }
  return e;
}

type SchemaRow = {
  table: string; kind: string; star: boolean; tcomment: string | null;
  col: string; type: string; nullable: boolean; ccomment: string | null;
};

export async function getErpSchema(sql: Sql, opts: { role?: string } = {}) {
  const role = opts.role ?? SQL_ROLE;
  if (!(await roleExists(sql, role))) throw new Error(NOT_SET_UP);
  // has_*_privilege answers for the named role whoever asks, so this doesn't
  // need to run as it.
  const rows = await sql<SchemaRow[]>`
    SELECT c.relname AS table,
           CASE WHEN c.relkind IN ('v', 'm') THEN 'view' ELSE 'table' END AS kind,
           has_table_privilege(${role}, c.oid, 'SELECT') AS star,
           obj_description(c.oid, 'pg_class') AS tcomment,
           a.attname AS col,
           format_type(a.atttypid, a.atttypmod) AS type,
           NOT a.attnotnull AS nullable,
           col_description(c.oid, a.attnum) AS ccomment
      FROM pg_class c
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
     WHERE c.relnamespace = 'public'::regnamespace
       AND c.relkind IN ('r', 'p', 'v', 'm')
       AND has_schema_privilege(${role}, 'public', 'USAGE')
       AND has_column_privilege(${role}, c.oid, a.attnum, 'SELECT')
     ORDER BY c.relname, a.attnum`;
  if (rows.length === 0) {
    // The role exists but reads nothing: a restore without privileges (the
    // nightly dev sync) took its grants. SELECT mcp_reader_grants() restores them.
    throw new Error(`${NOT_SET_UP}: the role holds no grants here`);
  }
  const tables = new Map<string, {
    name: string; kind: string; selectStar: boolean; comment: string | null;
    columns: { name: string; type: string; nullable: boolean; comment: string | null }[];
  }>();
  for (const r of rows) {
    let t = tables.get(r.table);
    if (!t) {
      t = { name: r.table, kind: r.kind, selectStar: r.star, comment: r.tcomment, columns: [] };
      tables.set(r.table, t);
    }
    t.columns.push({ name: r.col, type: r.type, nullable: r.nullable, comment: r.ccomment });
  }
  return { tables: [...tables.values()] };
}

function onlyArgs(args: unknown, known: string[]) {
  const extra = Object.keys((args as Record<string, unknown>) ?? {}).filter(k => !known.includes(k));
  if (extra.length) throw new Error(`unknown argument(s): ${extra.join(', ')}; accepted: ${known.join(', ') || 'none'}`);
}

// Every query is logged with the client that sent it: the one audit trail of
// what was read. Rows are not logged.
export async function callErpSqlQuery(sql: Sql, args: any, clientId?: string): Promise<SqlResult> {
  onlyArgs(args, ['sql']);
  const text = typeof args?.sql === 'string' ? args.sql.slice(0, 4000) : null;
  const started = Date.now();
  try {
    const r = await runErpSql(sql, args?.sql);
    sqlLog.info('erp_sql_query', { clientId, sql: text, rows: r.rowCount, truncated: r.truncated, ms: Date.now() - started });
    return r;
  } catch (e) {
    sqlLog.info('erp_sql_query refused or failed', { clientId, sql: text, error: e instanceof Error ? e.message : String(e) });
    throw e;
  }
}

export async function callGetErpSchema(sql: Sql, args: any) {
  onlyArgs(args, []);
  return getErpSchema(sql);
}
