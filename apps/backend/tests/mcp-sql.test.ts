import postgres from 'postgres';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { resetDb, getTestDb, TEST_DATABASE_URL } from './helpers/db';
import { createOAuthClient } from '../src/oauth/clients';
import { signAccessToken, generateSigningKey, restrictScopesToRole } from '../src/oauth/tokens';
import { NOT_SET_UP, SQL_ROLE, checkQuery, execReadOnly, getErpSchema, runErpSql } from '../src/mcp/tools/sql';
import { api } from './helpers/app';
import { loginAs, ALEX } from './helpers/auth';

async function rpc(bearer: string, method: string, params: Record<string, unknown> = {}) {
  const r = await api('POST', '/api/mcp', {
    headers: { authorization: `Bearer ${bearer}` },
    body: { jsonrpc: '2.0', id: 1, method, params },
  });
  return r.body as any;
}
async function call(bearer: string, name: string, args: Record<string, unknown> = {}) {
  const body = await rpc(bearer, 'tools/call', { name, arguments: args });
  const text: string = body.result?.content?.[0]?.text ?? body.error?.message;
  return { isError: body.result?.isError === true || !!body.error, text, json: body.result?.isError || body.error ? null : JSON.parse(text) };
}

describe('erp:sql MCP tools', () => {
  let withSql: string;
  let withoutSql: string;
  const q = (sql: string) => call(withSql, 'erp_sql_query', { sql });

  beforeAll(async () => {
    await resetDb();
    const key = await generateSigningKey();
    process.env.__TEST_OAUTH_KEY__ = key;
    process.env.OAUTH_ISSUER_URL = 'http://localhost:8787';
    const env = {
      OAUTH_ISSUER_URL: 'http://localhost:8787',
      OAUTH_SIGNING_KEY_CURRENT: key,
      OAUTH_ACCESS_TOKEN_TTL_SEC: '900',
    } as any;
    const alex = await loginAs(ALEX);
    const client = await createOAuthClient(getTestDb(), {
      name: 'sql', redirectUris: [], grantTypes: ['client_credentials'],
      scopes: ['erp:sql', 'market:read'], createdBy: alex.user.id, public: false,
    });
    withSql = await signAccessToken(env, { clientId: client.clientId, userId: alex.user.id, scopes: ['erp:sql'] });
    withoutSql = await signAccessToken(env, { clientId: client.clientId, userId: alex.user.id, scopes: ['market:read'] });
  });

  describe('scope', () => {
    it('shows both tools only to a token holding erp:sql', async () => {
      const names = (t: any) => t.result.tools.map((x: any) => x.name);
      expect(names(await rpc(withSql, 'tools/list'))).toEqual(expect.arrayContaining(['erp_sql_query', 'get_erp_schema']));
      const other = names(await rpc(withoutSql, 'tools/list'));
      expect(other).not.toContain('erp_sql_query');
      expect(other).not.toContain('get_erp_schema');
    });

    it('refuses the call without erp:sql', async () => {
      const body = await rpc(withoutSql, 'tools/call', { name: 'erp_sql_query', arguments: { sql: 'SELECT 1' } });
      expect(body.error?.message).toMatch(/insufficient_scope: erp:sql/);
    });

    it('is manager-only', () => {
      expect(restrictScopesToRole(['erp:sql'], 'purchaser')).toEqual([]);
      expect(restrictScopesToRole(['erp:sql'], 'manager')).toEqual(['erp:sql']);
    });

    it('marks both tools read-only', async () => {
      const tools = (await rpc(withSql, 'tools/list')).result.tools.filter((t: any) => t.name.includes('erp_'));
      expect(tools.length).toBe(2);
      for (const t of tools) expect(t.annotations.readOnlyHint).toBe(true);
    });
  });

  describe('queries', () => {
    it('runs a SELECT and returns columns, rows and truncated', async () => {
      const n = (await getTestDb()<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM orders`)[0].n;
      const r = await q('SELECT count(*)::int AS n, max(id) AS last FROM orders;');
      expect(r.isError).toBe(false);
      expect(r.json.columns).toEqual([{ name: 'n', type: 'integer' }, { name: 'last', type: 'text' }]);
      expect(r.json.rows[0][0]).toBe(n);
      expect(r.json.truncated).toBe(false);
    });

    it('keeps duplicate column names apart', async () => {
      const r = await q('SELECT 1 AS a, 2 AS a');
      expect(r.json.rows).toEqual([[1, 2]]);
    });

    it('accepts WITH, VALUES, a join and literals holding semicolons and parentheses', async () => {
      expect((await q("WITH x AS (SELECT status FROM sell_orders) SELECT count(*)::int FROM x")).isError).toBe(false);
      expect((await q('VALUES (1), (2)')).json.rows).toEqual([[1], [2]]);
      expect((await q("SELECT 'a;b)' AS s, $$c;(d$$ AS t, \"order\" FROM (SELECT 1 AS \"order\") z")).json.rows)
        .toEqual([['a;b)', 'c;(d', 1]]);
      expect((await q("SELECT E'it\\'s;)' AS v")).json.rows).toEqual([["it's;)"]]);
      const join = await q('SELECT o.id, l.part_number FROM orders o JOIN order_lines l ON l.order_id = o.id LIMIT 3');
      expect(join.isError).toBe(false);
    });

    it('caps the rows at 2000 and says so', async () => {
      const over = await q('SELECT g FROM generate_series(1, 5000) g');
      expect(over.json.rows.length).toBe(2000);
      expect(over.json.truncated).toBe(true);
      const exact = await q('SELECT g FROM generate_series(1, 2000) g');
      expect(exact.json.rows.length).toBe(2000);
      expect(exact.json.truncated).toBe(false);
    });

    it('reads granted columns of a column-granted table', async () => {
      const r = await q('SELECT email, role FROM users ORDER BY email LIMIT 1');
      expect(r.isError).toBe(false);
      expect(r.json.rows.length).toBe(1);
    });
  });

  describe('refusals', () => {
    const refused = async (sql: string, why: RegExp) => {
      const r = await q(sql);
      expect(r.isError, sql).toBe(true);
      expect(r.text, sql).toMatch(why);
    };

    it('refuses writes and DDL', async () => {
      await refused("UPDATE orders SET notes = 'x'", /only a query/);
      await refused('DELETE FROM orders', /only a query/);
      await refused("INSERT INTO item_types (name) VALUES ('x')", /only a query/);
      await refused('CREATE TABLE t (a int)', /only a query/);
      await refused('DROP TABLE orders', /only a query/);
      await refused("COPY orders TO '/tmp/x'", /only a query/);
      // Past the first filter, the wrapper and the transaction refuse them.
      await refused('WITH d AS (DELETE FROM orders RETURNING id) SELECT * FROM d', /WITH clause containing a data-modifying|read-only/);
      await refused('SELECT id FROM orders FOR UPDATE', /read-only|permission denied/);
      await refused("SELECT nextval('fx_rates_id_seq')", /read-only|permission denied/);
      await refused('SELECT 1 INTO TEMP t', /syntax error|INTO/);
    });

    it('refuses SET ROLE, RESET ROLE and settings', async () => {
      await refused('SET ROLE recycle', /only a query/);
      await refused('RESET ROLE', /only a query/);
      await refused('SET LOCAL statement_timeout = 0', /only a query/);
      await refused("SELECT set_config('role', 'recycle', true)", /set_config is not allowed/);
      await refused("SELECT \"set_config\"('session_authorization', 'recycle', true)", /set_config is not allowed/);
      await refused("SELECT pg_catalog.SET_CONFIG('role', 'recycle', false)", /SET_CONFIG is not allowed/);
      await refused("SELECT U&\"\\0073et_config\"('role', 'recycle', true)", /U& escaped/);
    });

    it('refuses functions that run SQL from a string or reach outside', async () => {
      await refused("SELECT query_to_xml('select password_hash from users', true, false, '')", /query_to_xml is not allowed/);
      await refused("SELECT ts_stat('select 1')", /ts_stat is not allowed/);
      await refused("SELECT pg_read_file('/etc/passwd')", /pg_read_file is not allowed/);
      await refused("SELECT * FROM dblink('host=x', 'select 1') AS t(a int)", /dblink is not allowed/);
      await refused('SELECT pg_advisory_lock(1)', /pg_advisory_lock is not allowed/);
      await refused("SELECT lo_import('/etc/passwd')", /lo_import is not allowed/);
    });

    it('refuses a second statement', async () => {
      await refused('SELECT 1; SELECT 2', /one statement/);
      await refused('SELECT 1; DELETE FROM orders', /one statement/);
      await refused("SELECT 'a\\'; RESET ROLE; SELECT 1", /one statement|unterminated/);
      await refused("SELECT 1;'x'", /one statement/);
    });

    it('refuses escapes through the wrapper', async () => {
      await refused('SELECT 1) AS x; RESET ROLE; SELECT * FROM refresh_tokens; SELECT (1', /parentheses|one statement/);
      await refused('SELECT 1) AS a UNION SELECT * FROM generate_series(1, 5000', /unbalanced parentheses/);
      await refused('SELECT 1 FROM orders --', /comments/);
      await refused('SELECT 1 /* ) AS q; */', /comments/);
      await refused('SELECT 1 FROM orders /*', /comments/);
      await refused("SELECT 'open", /unterminated/);
      await refused('SELECT $x$ never closed', /unterminated/);
    });

    it('refuses secret tables and columns', async () => {
      await refused('SELECT password_hash FROM users', /permission denied/);
      await refused('SELECT * FROM users', /permission denied/);
      await refused('SELECT * FROM refresh_tokens', /permission denied/);
      await refused('SELECT * FROM oauth_clients', /permission denied/);
      await refused('SELECT secret_hash FROM oauth_clients', /permission denied/);
      await refused('SELECT * FROM ai_provider_keys', /permission denied/);
      await refused('SELECT * FROM workspace_settings', /permission denied/);
      await refused('SELECT * FROM schema_migrations', /permission denied/);
      await refused('SELECT password_enc FROM fb_pool_accounts', /permission denied/);
      await refused('SELECT * FROM pg_authid', /permission denied/);
      await refused("SELECT current_setting('data_directory')", /pg_read_all_settings|permission denied|must be superuser/);
      await refused('SELECT mcp_reader_grants()', /permission denied/);
    });

    it('times out a query after 10 s', async () => {
      const started = Date.now();
      const r = await q('SELECT pg_sleep(12)');
      expect(r.isError).toBe(true);
      expect(r.text).toMatch(/10s limit/);
      expect(Date.now() - started).toBeLessThan(11_900);
    }, 20_000);

    it('refuses unknown arguments and a missing query', async () => {
      expect((await call(withSql, 'erp_sql_query', { sql: 'SELECT 1', limit: 5 })).text).toMatch(/unknown argument/);
      expect((await call(withSql, 'erp_sql_query', {})).text).toMatch(/sql is required/);
    });
  });

  describe('get_erp_schema', () => {
    it('lists what the role reads, and nothing else', async () => {
      const r = await call(withSql, 'get_erp_schema');
      expect(r.isError).toBe(false);
      const byName = new Map<string, any>(r.json.tables.map((t: any) => [t.name, t]));
      expect(byName.get('orders')?.selectStar).toBe(true);
      expect(byName.get('orders')?.columns.map((c: any) => c.name)).toContain('total_cost');
      const users = byName.get('users');
      expect(users?.selectStar).toBe(false);
      expect(users?.columns.map((c: any) => c.name)).toContain('email');
      expect(users?.columns.map((c: any) => c.name)).not.toContain('password_hash');
      expect(byName.get('fleet_minutes')?.kind).toBe('view');
      for (const hidden of ['refresh_tokens', 'oauth_clients', 'oauth_refresh_tokens', 'login_attempts',
        'ai_provider_keys', 'ebay_app_keys', 'schema_migrations', 'workspace_settings', 'tracker_secrets',
        'fb_chat_telegram_settings']) {
        expect(byName.has(hidden), hidden).toBe(false);
      }
      for (const t of r.json.tables) {
        for (const c of t.columns) expect(c.name, `${t.name}.${c.name}`).not.toMatch(/(_hash|_enc|password|secret)$/);
      }
    });
  });

  describe('without the role', () => {
    it('both tools answer that the role is not set up', async () => {
      const db = getTestDb();
      await expect(runErpSql(db, 'SELECT 1', { role: 'mcp_reader_absent' })).rejects.toThrow(NOT_SET_UP);
      await expect(getErpSchema(db, { role: 'mcp_reader_absent' })).rejects.toThrow(NOT_SET_UP);
    });
  });

  describe('session hygiene', () => {
    let one: postgres.Sql;
    beforeAll(() => { one = postgres(TEST_DATABASE_URL, { max: 1, onnotice: () => {} }); });
    afterAll(async () => { await one.end({ timeout: 5 }); });

    it('leaves the pooled connection as it found it', async () => {
      await runErpSql(one, 'SELECT 1');
      await expect(runErpSql(one, 'SELECT pg_sleep(0) FROM refresh_tokens')).rejects.toThrow(/permission denied/);
      const [row] = await one<{ cu: string; ro: string; to: string }[]>`
        SELECT current_user AS cu, current_setting('transaction_read_only') AS ro,
               current_setting('statement_timeout') AS to`;
      expect(row.cu).not.toBe('mcp_reader');
      expect(row.ro).toBe('off');
      expect(row.to).not.toBe('10s');
    });
  });

  // What holds when the lexical filter is fooled: the statement goes straight
  // to execReadOnly, as a parser bug would let it.
  describe('under the lexical filter', () => {
    const raw = (stmt: string) => execReadOnly(getTestDb(), stmt, SQL_ROLE);

    it('sends one statement only: the extended protocol refuses a second', async () => {
      await expect(raw('SELECT 1; RESET ROLE; SELECT password_hash FROM users'))
        .rejects.toThrow(/multiple commands/);
    });

    it('discards the rows of a query that switched its role back', async () => {
      await expect(raw("SELECT set_config('role', session_user, true) AS r"))
        .rejects.toThrow(/changed the role/);
    });

    it('still reads only as mcp_reader and only read-only', async () => {
      await expect(raw('SELECT password_hash FROM users')).rejects.toThrow(/permission denied/);
      await expect(raw("UPDATE item_types SET name = 'x'")).rejects.toThrow(/read-only|permission denied/);
    });
  });

  describe('checkQuery', () => {
    it('cuts trailing semicolons and keeps the query', () => {
      expect(checkQuery('  SELECT 1 ;; \n')).toBe('SELECT 1');
      expect(checkQuery('(SELECT 1)')).toBe('(SELECT 1)');
      expect(checkQuery('TABLE orders')).toBe('TABLE orders');
    });
  });
});
