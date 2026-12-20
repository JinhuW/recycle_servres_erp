// Child of db-connection-drop.test.ts: a fake Postgres that hangs up on its
// first connection once a transaction is open, and answers on the next.
import net from 'node:net';
import postgres from 'postgres';

const mode = process.argv[2];
const i32 = (n) => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; };
const msg = (type, body = Buffer.alloc(0)) => Buffer.concat([Buffer.from(type), i32(body.length + 4), body]);
const ready = (state) => msg('Z', Buffer.from(state));
const done = (tag, state) => Buffer.concat([msg('1'), msg('2'), msg('n'), msg('C', Buffer.from(`${tag}\0`)), ready(state)]);

let connections = 0;
const server = net.createServer((socket) => {
  const first = ++connections === 1;
  let started = false;
  let inTransaction = false;
  socket.on('error', () => {});
  socket.on('data', (data) => {
    if (!started) {
      started = true;
      socket.write(Buffer.concat([msg('R', i32(0)), ready('I')]));
    } else if (!first) {
      socket.write(done('SELECT 0', 'I'));
    } else if (data.toString('latin1').includes('begin')) {
      inTransaction = true;
      socket.write(done('BEGIN', 'T'));
      if (mode === 'closed-while-idle') setTimeout(() => socket.end(), 50);
    } else if (inTransaction) {
      if (mode === 'reset-on-query') socket.resetAndDestroy();
      else socket.end();
    }
  });
});

server.listen(0, '127.0.0.1', async () => {
  const sql = postgres({
    host: '127.0.0.1', port: server.address().port, user: 'x', database: 'x',
    max: 1, fetch_types: false, prepare: false,
  });
  const result = {};
  await sql.begin(async (tx) => {
    if (mode === 'closed-while-idle') await new Promise((r) => setTimeout(r, 300));
    await tx`select 1`;
  }).then(() => { result.begin = 'ok'; }, (e) => { result.begin = e.code ?? e.message; });
  await sql`select 2`.then(() => { result.next = 'ok'; }, (e) => { result.next = e.code ?? e.message; });
  process.stdout.write(JSON.stringify(result), () => process.exit(0));
});
