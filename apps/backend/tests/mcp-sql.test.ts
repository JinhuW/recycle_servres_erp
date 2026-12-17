import postgres from 'postgres';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { builtInAccess } from '@recycle-erp/shared';
import { resetDb, getTestDb, TEST_DATABASE_URL } from './helpers/db';
import { closeSharedDb } from '../src/db';
import { createOAuthClient } from '../src/oauth/clients';
import { signAccessToken, generateSigningKey, restrictScopes } from '../src/oauth/tokens';
import {
  MAX_RESULT_BYTES, NOT_SET_UP, SQL_ROLE, checkQuery, closeSqlReaders, execReadOnly, getErpSchema, readerPassword,
  runErpSql, scramVerifier, sqlReader, wrapSized,
} from '../src/mcp/tools/sql';
import { api, testEnv } from './helpers/app';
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
      name: 'sql', redirectUris: ['https://example.com/cb'], grantTypes: ['authorization_code', 'refresh_token'],
      scopes: ['erp:sql', 'market:read'], createdBy: alex.user.id, public: false,
    });
    withSql = await signAccessToken(env, { clientId: client.clientId, userId: alex.user.id, scopes: ['erp:sql'] });
    withoutSql = await signAccessToken(env, { clientId: client.clientId, userId: alex.user.id, scopes: ['market:read'] });
  });
  afterAll(async () => { await closeSqlReaders(); });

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
      expect(restrictScopes(['erp:sql'], { role: 'purchaser', access: builtInAccess('purchaser') })).toEqual([]);
      expect(restrictScopes(['erp:sql'], { role: 'manager', access: builtInAccess('manager') })).toEqual(['erp:sql']);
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

    it('keeps the query\'s row order and its columns when no row comes back', async () => {
      expect((await q('SELECT g FROM generate_series(1, 5) g ORDER BY g DESC')).json.rows).toEqual([[5], [4], [3], [2], [1]]);
      const none = await q('SELECT 1 AS a, \'x\'::text AS b WHERE false');
      expect(none.json).toEqual({ columns: [{ name: 'a', type: 'integer' }, { name: 'b', type: 'text' }], rows: [], rowCount: 0, truncated: false });
    });

    // 100 KB, then 5 MB: a CTE that concatenates ten copies at each step. The
    // lexical filter refuses ||, so these run beneath it, sized as the tool runs
    // them, to show the byte budget holds on its own.
    const sized = async (stmt: string) => execReadOnly(await sqlReader(testEnv), stmt, SQL_ROLE, { sized: true });
    const tenfold = (from: string, times: number) => {
      const steps = [`a0 AS (SELECT ${from}::text AS v)`];
      for (let i = 1; i <= times; i++) steps.push(`a${i} AS (SELECT ${Array(10).fill('v').join(' || ')} AS v FROM a${i - 1})`);
      return { cte: `WITH ${steps.join(', ')}`, last: `a${times}` };
    };

    it('stops the rows at about 1 MB, counted in the server, and says so', async () => {
      const { cte, last } = tenfold("'0123456789'", 4);   // 100 000 bytes
      const r = await sized(`${cte} SELECT g, v FROM generate_series(1, 50) g, ${last}`);
      expect(r.truncated).toBe(true);
      expect(r.rows.length).toBeGreaterThan(5);
      expect(r.rows.length).toBeLessThan(10);
      expect(Buffer.byteLength(JSON.stringify(r))).toBeLessThanOrEqual(MAX_RESULT_BYTES);
    });

    it('refuses a single row over the budget instead of returning it', async () => {
      const { cte, last } = tenfold("'01234'", 6);   // 5 000 000 bytes
      const err = await sized(`${cte} SELECT length(v) AS n, v FROM ${last}`).catch((e: Error) => e);
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toMatch(/first row alone is about \d+ bytes, over the 1000000-byte limit/);
      expect((err as Error).message.length).toBeLessThan(1000);
    });

    it('cuts an error message that quotes a long input', async () => {
      const long = '9'.repeat(15_000);
      const r = await q(`SELECT 'x${long}'::int`);
      expect(r.isError).toBe(true);
      expect(r.text).toMatch(/invalid input syntax for type integer/);
      expect(r.text).toMatch(/characters, cut\)$/);
      expect(r.text.length).toBeLessThan(2100);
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

    it('refuses functions that build one unbounded value, however they are spelt', async () => {
      await refused('SELECT json_agg(o) FROM orders o', /json_agg is not allowed in erp_sql_query: it builds one value of unbounded size/);
      await refused('SELECT "jsonb_agg"(o) FROM orders o', /jsonb_agg is not allowed/);
      await refused('SELECT JSONB_OBJECT_AGG(id, notes) FROM orders', /JSONB_OBJECT_AGG is not allowed/);
      await refused('SELECT json_object_agg_unique(id, notes) FROM orders', /json_object_agg_unique is not allowed/);
      await refused("SELECT pg_catalog . string_agg (id, ',') FROM orders", /string_agg is not allowed/);
      await refused('SELECT Array_Agg(id) FROM orders', /Array_Agg is not allowed/);
      await refused('SELECT array_agg_strict(id) FROM orders', /array_agg_strict is not allowed/);
      await refused('SELECT JSON_ARRAYAGG(id) FROM orders', /JSON_ARRAYAGG is not allowed/);
      await refused('SELECT json_objectagg(id VALUE notes) FROM orders', /json_objectagg is not allowed/);
      await refused('SELECT xmlagg(xmlelement(name a, id)) FROM orders', /xmlagg is not allowed/);
      await refused("SELECT repeat('x', 250000000)", /repeat is not allowed/);
      await refused("SELECT lpad('x', 250000000, 'y')", /lpad is not allowed/);
      await refused("SELECT rpad('x', 250000000)", /rpad is not allowed/);
      await refused('SELECT array_fill(1, ARRAY[100000000])', /array_fill is not allowed/);
      await refused('SELECT ARRAY (SELECT id FROM orders)', /array\(subquery\) is not allowed/i);
      await refused('SELECT JSON_ARRAY(SELECT id FROM orders)', /JSON_ARRAY\(subquery\) is not allowed/);
      await refused("SELECT length(format('%1000000000s', ''))", /format is not allowed/);
      await refused("SELECT id || 'x' FROM orders", /\|\| is not allowed/);
      await refused("SELECT concat(id, id) FROM orders", /concat is not allowed/);
      await refused("SELECT concat_ws(',', id, id) FROM orders", /concat_ws is not allowed/);
      await refused("SELECT replace(id, 'P', 'PP') FROM orders", /replace is not allowed/);
      await refused("SELECT textcat(id, id) FROM orders", /textcat is not allowed/);
      await refused("SELECT range_agg(int4range(1, 2)) FROM orders", /range_agg is not allowed/);
      // Only calls count: the names inside a string literal are data.
      expect((await q("SELECT count(*)::int FROM orders WHERE notes ILIKE '%repeat%' OR notes LIKE '%||%'")).isError)
        .toBe(false);
      expect((await q("SELECT $$format(x)$$ AS a, E'concat(\\'' AS b")).isError).toBe(false);
      expect((await q('SELECT ARRAY[1, 2] AS a')).json.rows).toEqual([[[1, 2]]]);
      expect((await q('SELECT json_build_array(1, 2) AS a')).isError).toBe(false);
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
      // The anti-detect profile and the retired seller tables and columns.
      await refused('SELECT device FROM fleet_slots', /permission denied/);
      await refused("SELECT device->>'cloak_seed' FROM fleet_slots", /permission denied/);
      await refused('SELECT * FROM fleet_slots', /permission denied/);
      for (const col of ['role', 'agent_on', 'agent_profile_id', 'home_cities']) {
        await refused(`SELECT ${col} FROM fleet_slots`, /permission denied|does not exist/);
      }
      for (const t of ['fb_ads', 'fb_ad_placements', 'fb_photo_pools', 'fb_threads', 'fb_messages',
        'fb_thread_events', 'fb_agent_profiles', 'fb_agent_runs', 'fb_agent_eval_cases', 'fb_agent_eval_runs']) {
        await refused(`SELECT 1 FROM ${t}`, /permission denied|does not exist/);
      }
      expect((await q('SELECT account_no, rest_until FROM fleet_slots LIMIT 1')).isError).toBe(false);
    });

    it('times out a query after 10 s', async () => {
      const started = Date.now();
      const r = await q('SELECT pg_sleep(12)');
      expect(r.isError).toBe(true);
      expect(r.text).toMatch(/10s limit/);
      expect(Date.now() - started).toBeLessThan(11_900);
    }, 20_000);

    it('logs the whole query, however long', async () => {
      const lines: string[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
      try {
        const pad = 'x'.repeat(6000);
        const sql = `SELECT '${pad}' AS pad, count(*)::int FROM orders`;
        expect((await q(sql)).isError).toBe(false);
        const logged = lines.map(l => JSON.parse(l)).find(l => l.message === 'erp_sql_query');
        expect(logged?.sql).toBe(sql);
      } finally {
        spy.mockRestore();
      }
    });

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
      const workers = byName.get('fb_worker_accounts')?.columns.map((c: any) => c.name);
      expect(workers).toContain('account_no');
      expect(workers).not.toContain('proxy_url');
      expect(workers).not.toContain('exit_ip');
      const slots = byName.get('fleet_slots')?.columns.map((c: any) => c.name);
      expect(slots).toContain('account_no');
      for (const gone of ['device', 'role', 'agent_on', 'agent_profile_id', 'home_cities', 'proxy_url']) {
        expect(slots, gone).not.toContain(gone);
      }
      expect(byName.has('fb_ads')).toBe(false);
      expect(byName.has('fb_agent_profiles')).toBe(false);
      const lines = new Map<string, any>(byName.get('order_lines').columns.map((c: any) => [c.name, c]));
      expect(lines.get('qty').comment).toMatch(/still in stock.*Sold.*last sale/);
      expect(lines.get('qty_purchased').comment).toMatch(/COALESCE\(qty_purchased, qty\)/);
      expect(lines.get('status').comment).toMatch(/Sold/);
      for (const hidden of ['refresh_tokens', 'oauth_clients', 'oauth_refresh_tokens', 'login_attempts',
        'ai_provider_keys', 'ebay_app_keys', 'schema_migrations', 'workspace_settings', 'tracker_secrets',
        'fb_chat_telegram_settings', 'fb_proxies', 'fb_ip_accounts', 'fb_ip_resets', 'fleet_proxies',
        'fleet_proxy_checks', 'fleet_proxy_exit_changes', 'fleet_proxy_rounds']) {
        expect(byName.has(hidden), hidden).toBe(false);
      }
      for (const t of r.json.tables) {
        for (const c of t.columns) {
          expect(c.name, `${t.name}.${c.name}`).not.toMatch(/(_hash|_enc|password|secret|proxy_url|exit_ip)$/);
        }
      }
    });
  });

  describe('the role', () => {
    it('is a plain login that is a member of nothing, read-only with a 10 s timeout by default', async () => {
      const [role] = await getTestDb()<any[]>`
        SELECT rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls,
               rolconnlimit, rolconfig,
               (SELECT count(*)::int FROM pg_auth_members m WHERE m.member = r.oid) AS member_of
          FROM pg_roles r WHERE rolname = ${SQL_ROLE}`;
      expect(role).toMatchObject({
        rolcanlogin: true, rolsuper: false, rolcreatedb: false, rolcreaterole: false,
        rolreplication: false, rolbypassrls: false, rolconnlimit: 5, member_of: 0,
      });
      expect(role.rolconfig).toEqual(expect.arrayContaining([
        'default_transaction_read_only=on', 'statement_timeout=10s', 'work_mem=4MB', 'temp_file_limit=256MB',
      ]));
    });

    it('gets a SCRAM verifier, never the password, and logs in with it', async () => {
      await sqlReader(testEnv);
      const [{ pw }] = await getTestDb()<{ pw: string }[]>`SELECT rolpassword AS pw FROM pg_authid WHERE rolname = ${SQL_ROLE}`;
      expect(pw).toMatch(/^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
      expect(pw).not.toContain(readerPassword(testEnv.JWT_SECRET));
      // The test server's pg_hba says md5, which Postgres turns into a SCRAM
      // exchange for a SCRAM verifier: this login proves the verifier.
      const r = await execReadOnly(await sqlReader(testEnv), 'SELECT current_user, session_user');
      expect(r.rows).toEqual([[SQL_ROLE, SQL_ROLE]]);
    });

    it('builds the verifier per RFC 5802 (fixed salt)', () => {
      const v = scramVerifier('pencil', Buffer.from('W22ZaJ0SNY7soEsUEjb6gQ==', 'base64'), 4096);
      expect(v.startsWith('SCRAM-SHA-256$4096:W22ZaJ0SNY7soEsUEjb6gQ==$')).toBe(true);
      expect(scramVerifier('pencil', Buffer.from('W22ZaJ0SNY7soEsUEjb6gQ==', 'base64'), 4096)).toBe(v);
      expect(scramVerifier('pencil')).not.toBe(v);
    });
  });

  describe('not set up', () => {
    it('both tools say so when the role is missing', async () => {
      await expect(runErpSql(testEnv, 'SELECT 1', { role: 'mcp_reader_absent' })).rejects.toThrow(NOT_SET_UP);
      await expect(getErpSchema(testEnv, { role: 'mcp_reader_absent' })).rejects.toThrow(NOT_SET_UP);
    });

    it('both tools say so when the app\'s user may not set the password', async () => {
      const plain = 'mcp_sql_test_plain';
      const db = getTestDb();
      await db.unsafe(`DROP ROLE IF EXISTS ${plain}`);
      await db.unsafe(`CREATE ROLE ${plain} LOGIN PASSWORD 'plain-test-pw'`);
      try {
        const u = new URL(TEST_DATABASE_URL);
        u.username = plain;
        u.password = 'plain-test-pw';
        const env = { DATABASE_URL: u.toString(), JWT_SECRET: 'another-secret', DB_POOL_MAX: '1' } as any;
        await expect(runErpSql(env, 'SELECT 1')).rejects.toThrow(NOT_SET_UP);
        await expect(getErpSchema(env)).rejects.toThrow(NOT_SET_UP);
      } finally {
        await closeSharedDb();
        await db.unsafe(`DROP ROLE IF EXISTS ${plain}`);
      }
    });
  });

  // What holds when the lexical filter is fooled: the statement goes straight
  // to the reader's connection, as a parser bug would let it.
  describe('under the lexical filter', () => {
    const raw = async (stmt: string) => execReadOnly(await sqlReader(testEnv), stmt);

    it('runs as mcp_reader for both current_user and session_user', async () => {
      expect((await raw('SELECT current_user, session_user')).rows).toEqual([[SQL_ROLE, SQL_ROLE]]);
    });

    it('cannot switch to the superuser', async () => {
      // The test database's own login: recycle locally, postgres in CI.
      const [{ su }] = await getTestDb()<{ su: string }[]>`SELECT session_user AS su`;
      await expect(raw(`SELECT set_config('role', '${su}', true)`)).rejects.toThrow(/permission denied/);
      await expect(raw(`SELECT set_config('session_authorization', '${su}', true)`)).rejects.toThrow(/permission denied/);
      await expect(raw(`SET SESSION AUTHORIZATION "${su}"`)).rejects.toThrow(/permission denied/);
      await expect(raw(`SET ROLE "${su}"`)).rejects.toThrow(/permission denied/);
    });

    it('cannot read past its grants through SQL in a string, or reach the server\'s files', async () => {
      await expect(raw("SELECT query_to_xml('select password_hash from users', true, false, '')"))
        .rejects.toThrow(/permission denied/);
      await expect(raw("SELECT pg_read_file('/etc/passwd')")).rejects.toThrow(/permission denied/);
      await expect(raw("SELECT lo_import('/etc/passwd')")).rejects.toThrow(/permission denied|read-only/);
      await expect(raw('SELECT password_hash FROM users')).rejects.toThrow(/permission denied/);
      await expect(raw('SELECT * FROM refresh_tokens')).rejects.toThrow(/permission denied/);
    });

    it('runs with temp_file_limit 256MB, which it cannot raise, and work_mem 4MB', async () => {
      expect((await raw("SELECT current_setting('temp_file_limit'), current_setting('work_mem')")).rows)
        .toEqual([['256MB', '4MB']]);
      await expect(raw("SELECT set_config('temp_file_limit', '-1', true)")).rejects.toThrow(/permission denied to set parameter/);
      await expect(raw("SET LOCAL temp_file_limit = '1TB'")).rejects.toThrow(/permission denied to set parameter/);
    });

    it('cuts the rows past the byte budget inside the server', async () => {
      const pool = await sqlReader(testEnv);
      const rows = await pool.begin('read only', tx => tx.unsafe(
        wrapSized("SELECT g, 'abcdefghij'::text AS t, 'same' AS t FROM generate_series(1, 5) g", 3, 60), [],
      ).values()) as unknown as unknown[][];
      // Each row's text, (1,abcdefghij,same), is 19 to 20 bytes.
      expect(rows.map(r => r.slice(1))).toEqual([
        [1, 'abcdefghij', 'same'], [2, 'abcdefghij', 'same'], [3, 'abcdefghij', 'same'],
        [null, null, null], [null, null, null],
      ]);
      expect(rows.map(r => Number(r[0]))).toEqual([19, 38, 57, 76, 95]);
    });

    it('refuses a huge first row even with no lexical filter in front', async () => {
      const pool = await sqlReader(testEnv);
      await expect(execReadOnly(pool, "SELECT repeat('x', 5000000) AS v", SQL_ROLE, { sized: true }))
        .rejects.toThrow(/first row alone is about 500000\d bytes/);
    });

    it('sends one statement only: the extended protocol refuses a second', async () => {
      await expect(raw('SELECT 1; SELECT password_hash FROM users')).rejects.toThrow(/multiple commands/);
    });

    it('writes nothing', async () => {
      await expect(raw("UPDATE item_types SET name = 'x'")).rejects.toThrow(/read-only|permission denied/);
      await expect(raw('CREATE TABLE mcp_sql_probe (a int)')).rejects.toThrow(/read-only|permission denied/);
    });

    it('leaves its session as it found it', async () => {
      await sqlReader(testEnv);
      const u = new URL(TEST_DATABASE_URL);
      u.username = SQL_ROLE;
      u.password = readerPassword(testEnv.JWT_SECRET);
      const one = postgres(u.toString(), { max: 1, onnotice: () => {} });
      try {
        await execReadOnly(one, "SELECT set_config('application_name', 'poisoned', false)");
        const r = await execReadOnly(one, "SELECT current_setting('application_name') <> 'poisoned', current_setting('transaction_read_only')");
        expect(r.rows).toEqual([[true, 'on']]);
      } finally {
        await one.end({ timeout: 5 });
      }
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
