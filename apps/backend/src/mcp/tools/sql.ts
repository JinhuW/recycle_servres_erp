// erp:sql: one read-only SQL query at a time, for the questions no read tool
// answers. Manager-only, and unticked by default on the consent page.
//
// The walls, strongest first:
//   1. The query runs on its own connection that logs in AS mcp_reader
//      (sqlReader below): a LOGIN role that is no superuser, is a member of
//      no other role, and holds SELECT on an allowlist of tables and columns
//      (migration 0296). There is no superuser in the session to switch back
//      to, so set_config('role', ...) and SET SESSION AUTHORIZATION fail on
//      privileges.
//   2. The transaction is BEGIN READ ONLY with a 10 s statement timeout and
//      4 MB work_mem (also the role's defaults, with temp_file_limit 256 MB,
//      which the role cannot raise), and is always rolled back, so a session
//      setting a query manages to change dies with it.
//   3. The query is sent alone over the extended protocol, which refuses a
//      second statement, wrapped in a SELECT over (<q>) AS q, which refuses
//      anything but a query. The wrapper also caps the answer's size inside
//      Postgres (wrapSized): a row past the byte budget comes back with its
//      columns NULL, and the rows are read through a cursor, so no more than
//      about the budget ever reaches this process.
//   4. A lexical first filter (checkQuery): one statement, no comments,
//      balanced parentheses, a query keyword first, and none of the functions
//      in DENIED_FUNCTIONS. Defence in depth only: walls 1 to 3 hold without it
//      (tests/mcp-sql.test.ts, "under the lexical filter"). It gives the model
//      a clear refusal and keeps it off functions it has no use for, and off
//      the ones that build one unbounded value in the server's memory.

import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import postgres from 'postgres';
import type { Sql } from 'postgres';
import { getDb } from '../../db';
import { log } from '../../lib/log';
import type { Env } from '../../types';

const sqlLog = log.child({ module: 'mcp-sql' });

export const SQL_ROLE = 'mcp_reader';
export const ROW_CAP = 2000;
const TIMEOUT = '10s';
const WORK_MEM = '4MB';
const MAX_QUERY_CHARS = 20_000;
// What one answer may carry: about 1 MB, counted in Postgres as the rows'
// text (octet_length of each row) and again here as JSON. A wide jsonb column
// times 2000 rows would otherwise be megabytes the model can't use, and an
// unbounded one would exhaust this process.
export const MAX_RESULT_BYTES = 1_000_000;
// Rows per cursor fetch: what may arrive past the budget is this many rows of
// NULLs.
const FETCH_ROWS = 100;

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
      'were more, or when the rows passed about 1 MB), so aggregate or add your own LIMIT. A single row over ' +
      '1 MB is refused: select fewer columns or cut long ones with left(col, n). ' +
      'Functions that change settings or run SQL from a string (set_config, query_to_xml, ts_stat, dblink, ' +
      'pg_read_file, advisory locks and similar) are refused, and so are those that build one value of ' +
      'unbounded size: repeat, lpad, rpad, format, array_fill, ARRAY(subquery), JSON_ARRAY(subquery), ' +
      'array_agg, json_agg, jsonb_agg, json_object_agg, jsonb_object_agg, json_arrayagg, json_objectagg, ' +
      'string_agg, xmlagg, range_agg, and concatenation in any form (||, concat, concat_ws, replace, ' +
      'regexp_replace, overlay). Return rows, or the parts as separate columns, instead, or count / sum / ' +
      'min / max them. ' +
      'Returns { columns: [{ name, type }], rows: [[value, …], …] in column order, rowCount, truncated }. ' +
      'Money: order_lines.unit_cost, orders.total_cost and sell_order_lines.unit_price are USD; ' +
      'accounting_entries.amount and bank_transactions.amount are in their row\'s currency column, and ' +
      'accounting_entries.amount_cny is RMB. For profit, cost and commission use ' +
      'get_dashboard or get_accounting_summary instead: their numbers apply rules raw rows do not. ' +
      'Quantities: an order_lines row is one PO line and one stock lot. qty is the units still in stock, ' +
      'except on a lot whose status is \'Sold\', which keeps the size of its last sale, so count stock as ' +
      'SUM(qty) WHERE status <> \'Sold\'. What was bought (what get_purchase_order shows) is ' +
      'COALESCE(qty_purchased, qty): qty_purchased is set once a sale or transfer splits part of the lot off, ' +
      'and a sale never changes it. A row with found_of set is a found lot: units found beyond the lot it ' +
      'names, at unit_cost 0; it is stock but was never bought, so leave it out of what a PO bought. ' +
      'status is Draft, In Transit, Reviewing or Done with the PO (Reviewing and ' +
      'Done are sellable), Sold or Archived. ' +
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

// Defence in depth (wall 4): refused anywhere in the text, string literals
// included, since a literal is how query_to_xml and ts_stat take their SQL. Identifiers can't be spelled
// another way once U& escapes are refused: unquoted ones fold to lower case,
// a quoted one still contains the name, and whitespace or a schema prefix
// before the parenthesis leaves the name whole.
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

// Functions that build one value of unbounded size, in the server's memory
// and then in this process: a padding, repeat or format width, an aggregate
// that folds rows into one array, string, JSON, XML or range value (the
// _strict and _unique variants too), and concatenation in any spelling (||,
// concat, replace and the functions behind the operator), which doubles a
// value once per CTE it passes through. Postgres has no per-query memory cap:
// work_mem bounds neither an aggregate's state nor one value. ARRAY(SELECT
// ...) and JSON_ARRAY(SELECT ...) are the constructor forms of array_agg and
// json_agg; ARRAY[...] is a literal and stays allowed. Matched against the
// query with its string literals blanked, so a pattern such as '%repeat%'
// passes; a quoted identifier stays, since "repeat"(...) is still a call.
const UNBOUNDED_BUILDERS = new RegExp(
  '\\b(' + [
    'repeat', 'lpad', 'rpad', 'array_fill', 'array_agg\\w*', 'json_agg\\w*', 'jsonb_agg\\w*',
    'json_object_agg\\w*', 'jsonb_object_agg\\w*', 'json_arrayagg', 'json_objectagg', 'string_agg',
    'xmlagg', 'range_agg', 'range_intersect_agg', 'format', 'concat', 'concat_ws', 'replace',
    'regexp_replace', 'overlay', 'textcat', 'anytextcat', 'textanycat', 'byteacat', 'array_cat',
    'jsonb_concat',
  ].join('|') + ')\\b"?\\s*\\(|\\b(array)"?\\s*\\(|\\b(json_array)"?\\s*\\([\\s(]*(?:select|values|with|table)\\b|(\\|\\|)',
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
  // The query with every string literal's body blanked, for UNBOUNDED_BUILDERS.
  let code = '';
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
      const start = i;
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
      code += `'${' '.repeat(Math.max(0, i - start - 2))}'`;
      continue;
    }
    if (c === '"') {
      const start = i;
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
      code += s.slice(start, i);
      continue;
    }
    if (c === '$' && !IDENT_CHAR.test(prev)) {
      const tag = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(s.slice(i));
      if (tag) {
        const end = s.indexOf(tag[0], i + tag[0].length);
        if (end < 0) throw new Error('unterminated dollar-quoted string');
        code += `'${' '.repeat(end + tag[0].length - i - 2)}'`;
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
    code += c;
    i++;
  }
  if (depth !== 0) throw new Error('unbalanced parentheses: a ( is never closed');
  const builder = code.match(UNBOUNDED_BUILDERS);
  if (builder) {
    const name = builder[1] ?? builder[4] ?? `${builder[2] ?? builder[3]}(subquery)`;
    throw new Error(
      `${name} is not allowed in erp_sql_query: it builds one value of unbounded size. ` +
      'Return the rows (or the parts as separate columns) instead, with a LIMIT, or aggregate them with ' +
      'count, sum, min or max');
  }
  const query = (firstSemicolon >= 0 ? s.slice(0, firstSemicolon) : s).trim();
  if (!/^[\s(]*(select|with|values|table)\b/i.test(query)) {
    throw new Error('only a query is accepted: start with SELECT, WITH, VALUES or TABLE');
  }
  return query;
}

// The newline before the closing parenthesis is belt and braces: comments are
// refused already, but a -- that got through could not reach the wrapper.
// Run with LIMIT 0 first, for the query's columns: names (duplicates
// included) and types, before a row is computed.
export const describeQuery = (query: string) => `SELECT * FROM (\n${query}\n) AS q LIMIT 0`;

// The query again, renamed positionally to c0…cN so duplicate or odd names
// don't matter, with the running size of its rows (each row's text, a
// stand-in for its JSON) in front. A row that takes the total past the budget
// comes back as the total and NULLs: Postgres measures it, and it never
// crosses the wire. ROWS UNBOUNDED PRECEDING keeps the sum running row by row;
// without a frame it would be the whole result's, computed before the first
// row.
export function wrapSized(query: string, columnCount: number, budget: number = MAX_RESULT_BYTES): string {
  const names = Array.from({ length: columnCount }, (_, i) => `c${i}`);
  const cols = names.map(n => `, CASE WHEN w."?size" <= ${budget} THEN w.${n} END`).join('');
  const alias = columnCount > 0 ? `(${names.join(', ')})` : '';
  return `SELECT w."?size"${cols} FROM (` +
    `SELECT sum(octet_length(q::text)) OVER (ROWS UNBOUNDED PRECEDING) AS "?size", q.* ` +
    `FROM (\n${query}\n) AS q${alias} LIMIT ${ROW_CAP + 1}) AS w`;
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

// ---- The reader's own connection ------------------------------------------
//
// The one pool besides db.ts's shared one, on purpose: it logs in AS
// mcp_reader, so its sessions have no superuser behind them to switch back to.
// Two connections at most (the role's CONNECTION LIMIT is 5, for two
// instances overlapping in a deploy).

// The password is derived, not stored: every instance computes the same one
// from JWT_SECRET, so no env var is added and nothing is written down. Hex, so
// SASLprep leaves it as it is.
export function readerPassword(jwtSecret: string): string {
  return createHmac('sha256', jwtSecret).update('mcp_reader/v1').digest('hex');
}

// A SCRAM-SHA-256 verifier (RFC 5802 §3, RFC 7677), in the form Postgres
// stores in pg_authid.rolpassword. ALTER ROLE … PASSWORD takes it as it is,
// so the plaintext never reaches a statement, the server or its log.
export function scramVerifier(password: string, salt: Buffer = randomBytes(16), iterations = 4096): string {
  const salted = pbkdf2Sync(password, salt, iterations, 32, 'sha256');
  const clientKey = createHmac('sha256', salted).update('Client Key').digest();
  const storedKey = createHash('sha256').update(clientKey).digest();
  const serverKey = createHmac('sha256', salted).update('Server Key').digest();
  return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey.toString('base64')}:${serverKey.toString('base64')}`;
}

type ReaderEnv = Pick<Env, 'DATABASE_URL' | 'JWT_SECRET'>;
type Reader = { pool: Sql; ready: Promise<void> | null };
const readers = new Map<string, Reader>();

function readerUrl(databaseUrl: string, role: string, password: string): string {
  // Same host, database and query string (sslmode) as the shared pool; only
  // the login changes.
  const u = new URL(databaseUrl);
  u.username = role;
  u.password = password;
  return u.toString();
}

const code = (e: unknown) => (e as { code?: string })?.code;

// Sets the role's password through the shared pool. 42501: this database
// user may not alter the role; 42704: the role doesn't exist.
async function setReaderPassword(main: Sql, role: string, password: string): Promise<void> {
  if ((await main`SELECT 1 FROM pg_roles WHERE rolname = ${role}`).length === 0) throw new Error(NOT_SET_UP);
  const verifier = scramVerifier(password);
  // Utility statements take no parameters. The verifier is base64, digits and
  // $ : only, checked here, so it can sit in a literal.
  if (!/^SCRAM-SHA-256\$\d+:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/.test(verifier)) {
    throw new Error('bad SCRAM verifier');
  }
  try {
    await main.unsafe(`ALTER ROLE "${role.replace(/"/g, '""')}" PASSWORD '${verifier}'`);
  } catch (e) {
    const c = code(e);
    if (c === '42501' || c === '42704') throw new Error(NOT_SET_UP);
    throw e;
  }
}

// The reader pool, once its password is set: once per process (and per
// database URL and secret). A failure is forgotten, so the next call retries.
// `role` is for the tests, which point it at a role that doesn't exist.
export async function sqlReader(env: ReaderEnv, role: string = SQL_ROLE): Promise<Sql> {
  if (!env.DATABASE_URL || !env.JWT_SECRET) throw new Error(NOT_SET_UP);
  const password = readerPassword(env.JWT_SECRET);
  const key = `${env.DATABASE_URL}\0${role}\0${password}`;
  let r = readers.get(key);
  if (!r) {
    r = {
      pool: postgres(readerUrl(env.DATABASE_URL, role, password), {
        max: 2,
        idle_timeout: 20,
        connect_timeout: 10,
        prepare: false,
        onnotice: () => {},
        connection: { application_name: 'erp-mcp-sql', idle_in_transaction_session_timeout: 15_000 },
      }),
      ready: null,
    };
    readers.set(key, r);
  }
  const reader = r;
  reader.ready ??= setReaderPassword(getDb(env as Env), role, password)
    .catch((e: unknown) => { reader.ready = null; throw e; });
  await reader.ready;
  return reader.pool;
}

// For shutdown and the tests.
export async function closeSqlReaders(): Promise<void> {
  const all = [...readers.values()];
  readers.clear();
  await Promise.all(all.map(r => r.pool.end({ timeout: 5 }).catch(() => { /* already closed */ })));
}

// A login that fails (28P01) means another instance, or a JWT_SECRET
// rotation, set a different password: set ours again and retry once. A login
// that still fails, or a role that may not log in (28000), is "not set up".
async function withReader<T>(env: ReaderEnv, role: string, run: (pool: Sql) => Promise<T>): Promise<T> {
  const loginFailed = (e: unknown) => {
    const c = code(e);
    return c === '28P01' || c === '28000'
      ? new Error(`${NOT_SET_UP}: ${role} could not log in (${(e as Error).message})`)
      : e;
  };
  try {
    return await run(await sqlReader(env, role));
  } catch (e) {
    if (code(e) !== '28P01') throw loginFailed(e);
    for (const r of readers.values()) r.ready = null;
    try {
      return await run(await sqlReader(env, role));
    } catch (again) {
      throw loginFailed(again);
    }
  }
}

// ---- Running a query -------------------------------------------------------

// Thrown to roll the transaction back once the rows are in hand.
class Rollback extends Error {
  constructor(readonly result: SqlResult) { super('rollback'); }
}

export async function runErpSql(env: ReaderEnv, rawQuery: unknown, opts: { role?: string } = {}): Promise<SqlResult> {
  const query = checkQuery(rawQuery);
  const role = opts.role ?? SQL_ROLE;
  return withReader(env, role, pool => execReadOnly(pool, query, role, { sized: true }));
}

// postgres.js types leave `simple` out of UnsafeQueryOptions, but unsafe()
// reads it: false sends the text over the extended protocol, which refuses a
// second statement. unsafe() with no parameters would otherwise use the simple
// protocol, which runs as many statements as it is given.
const EXTENDED_PROTOCOL = { simple: false } as unknown as postgres.UnsafeQueryOptions;

type Column = { name: string; type: number };

const tooBig = (bytes: number) => new Error(
  `the first row alone is about ${bytes} bytes, over the ${MAX_RESULT_BYTES}-byte limit of one answer; ` +
  'select fewer columns, or cut long values with left(col, 1000)');

// Walls 1 to 3. With `sized`, `query` is a query (runErpSql has checked it):
// it is described, wrapped by wrapSized and read through a cursor, so Postgres
// stops each row past the byte budget. Without it, `statement` goes to the
// reader's connection exactly as it is, which is how the tests show walls 1
// and 2 hold on their own; the rows are still read through a cursor and
// counted here. Everything else goes through runErpSql.
export async function execReadOnly(
  pool: Sql, statement: string, role: string = SQL_ROLE, opts: { sized?: boolean } = {},
): Promise<SqlResult> {
  try {
    await pool.begin('read only', async (tx: postgres.TransactionSql) => {
      await tx.unsafe(`SET LOCAL statement_timeout = '${TIMEOUT}'`);
      await tx.unsafe(`SET LOCAL work_mem = '${WORK_MEM}'`);

      let cols: Column[] | null = null;
      let text = statement;
      if (opts.sized) {
        const described = await tx.unsafe(describeQuery(statement), [], EXTENDED_PROTOCOL).values();
        cols = ((described as any).columns ?? []) as Column[];
        text = wrapSized(statement, cols.length);
      }
      // The column set and the brackets around the rows are paid for first.
      let jsonBytes = 64;
      let truncated = false;
      const rows: unknown[][] = [];
      const pending = tx.unsafe(text, [], EXTENDED_PROTOCOL).values();
      read: for await (const batch of pending.cursor(FETCH_ROWS)) {
        cols ??= ((batch as any).columns ?? []) as Column[];
        for (const raw of batch as unknown as unknown[][]) {
          if (rows.length === ROW_CAP) { truncated = true; break read; }
          let row = raw;
          if (opts.sized) {
            const runningBytes = Number(raw[0]);
            if (runningBytes > MAX_RESULT_BYTES) {
              if (rows.length === 0) throw tooBig(runningBytes);
              truncated = true;
              break read;
            }
            row = raw.slice(1);
          }
          const out = row.map(jsonValue);
          const bytes = Buffer.byteLength(JSON.stringify(out)) + 1;
          if (jsonBytes + bytes > MAX_RESULT_BYTES) {
            if (rows.length === 0) throw tooBig(bytes);
            truncated = true;
            break read;
          }
          jsonBytes += bytes;
          rows.push(out);
        }
      }
      // A statement that returned no rows sent its columns all the same.
      cols ??= (((pending as any).statement?.columns) ?? []) as Column[];

      // Can't differ on a login session that holds no other role; checked
      // anyway, and the rows are dropped if it ever does.
      const [who] = await tx<{ cu: string; su: string }[]>`SELECT current_user AS cu, session_user AS su`;
      if (who.cu !== role || who.su !== role) throw new Error('the query changed the role it runs as, so its rows were discarded');

      const oids = [...new Set(cols.map(c => c.type))];
      const typeRows = oids.length
        ? await tx<{ oid: number; name: string }[]>`
            SELECT oid::int AS oid, format_type(oid, NULL) AS name FROM pg_type WHERE oid = ANY(${oids}::oid[])`
        : [];
      const typeName = new Map(typeRows.map(t => [t.oid, t.name]));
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

// Postgres quotes the offending input in some errors (22P02 repeats the whole
// value it could not cast), and the message is logged and handed to the model.
const MAX_ERROR_CHARS = 2000;

function explain(e: unknown): unknown {
  const err = e as { code?: string; message?: string };
  if (typeof err?.message === 'string' && err.message.length > MAX_ERROR_CHARS) {
    return Object.assign(
      new Error(`${err.message.slice(0, MAX_ERROR_CHARS)}… (${err.message.length} characters, cut)`),
      { code: err.code });
  }
  if (err?.code === '57014') return new Error(`the query ran past the ${TIMEOUT} limit and was cancelled; narrow it or aggregate`);
  if (err?.code === '42501' && err.message && /permission denied for (table|view|column|relation)/.test(err.message)) {
    return new Error(`${err.message}: erp_sql_query reads only what get_erp_schema lists (name the columns where selectStar is false)`);
  }
  return e;
}

type SchemaRow = {
  table: string; kind: string; star: boolean; tcomment: string | null;
  col: string; type: string; nullable: boolean; ccomment: string | null;
};

// Read as mcp_reader itself, over its own connection: the answer is what that
// login can read, and a role that can't log in fails here as in the query tool.
export async function getErpSchema(env: ReaderEnv, opts: { role?: string } = {}) {
  const role = opts.role ?? SQL_ROLE;
  const rows = await withReader(env, role, pool => pool.begin('read only', tx => tx<SchemaRow[]>`
    SELECT c.relname AS table,
           CASE WHEN c.relkind IN ('v', 'm') THEN 'view' ELSE 'table' END AS kind,
           has_table_privilege(c.oid, 'SELECT') AS star,
           obj_description(c.oid, 'pg_class') AS tcomment,
           a.attname AS col,
           format_type(a.atttypid, a.atttypmod) AS type,
           NOT a.attnotnull AS nullable,
           col_description(c.oid, a.attnum) AS ccomment
      FROM pg_class c
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
     WHERE c.relnamespace = 'public'::regnamespace
       AND c.relkind IN ('r', 'p', 'v', 'm')
       AND has_schema_privilege('public', 'USAGE')
       AND has_column_privilege(c.oid, a.attnum, 'SELECT')
     ORDER BY c.relname, a.attnum`));
  if (rows.length === 0) {
    // The role exists but reads nothing: a restore without privileges took
    // its grants. SELECT mcp_reader_grants() puts them back (the dev sync does).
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

// Every query is logged whole, with the client that sent it: the one audit
// trail of what was read. Cutting it short would let padding hide the part
// that reads. A query past MAX_QUERY_CHARS is refused, so the line is
// bounded. Rows are not logged.
export async function callErpSqlQuery(env: ReaderEnv, args: any, clientId?: string): Promise<SqlResult> {
  onlyArgs(args, ['sql']);
  const text = typeof args?.sql === 'string' ? args.sql.slice(0, MAX_QUERY_CHARS + 1) : null;
  const started = Date.now();
  try {
    const r = await runErpSql(env, args?.sql);
    sqlLog.info('erp_sql_query', { clientId, sql: text, rows: r.rowCount, truncated: r.truncated, ms: Date.now() - started });
    return r;
  } catch (e) {
    sqlLog.info('erp_sql_query refused or failed', { clientId, sql: text, error: e instanceof Error ? e.message : String(e) });
    throw e;
  }
}

export async function callGetErpSchema(env: ReaderEnv, args: any) {
  onlyArgs(args, []);
  return getErpSchema(env);
}
