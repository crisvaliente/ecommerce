import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync, execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID, createHmac } from 'node:crypto';
import { processMercadoPagoWebhook } from '../src/lib/mercadoPagoWebhook.ts';

// No fallback to active Supabase. Explicit opt-in is mandatory.
const enabled = process.env.MP_WEBHOOK_DISPOSABLE === '1';
const image = 'public.ecr.aws/supabase/postgres:15.8.1.085@sha256:af083ef64d0408c8f098ee6f5c364a59b26f36fbc0f3a334a62c5c1d57362e9b';
const env = { PATH: process.env.PATH, DOCKER_HOST: 'unix:///var/run/docker.sock' };
const docker = (...args) => execFileSync('docker', ['--host', env.DOCKER_HOST, ...args], {
  encoding: 'utf8', timeout: 30000, env, stdio: ['pipe', 'pipe', 'pipe'],
});
const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const literal = value => value === null ? 'null' : "'" + String(typeof value === 'object' ? JSON.stringify(value) : value).replaceAll("'", "''") + "'";
const identifier = value => { assert.match(value, /^[a-z_][a-z_0-9]*$/); return '"' + value + '"'; };
const id = (prefix, tenant = 1) => `${prefix}0000000-0000-4000-8000-00000000000${tenant}`;
const tables = ['empresa', 'pedido', 'pedido_item', 'intento_pago', 'producto', 'producto_variante', 'webhook_recepcion_mp', 'empresa_mercadopago', 'mp_test_recovery_proof'];
const stateSql = `select jsonb_build_object(${tables.map(table => `${literal(table)},(select coalesce(jsonb_agg(row order by row::text),'[]') from (select to_jsonb(t)||jsonb_build_object('_xmin',xmin::text) row from ${table} t) s)`).join(',')});`;

// Narrow adapter: only shared-core select/eq/maybeSingle, insert, update and RPC.
// Real SQL as service_role; NOT a Supabase SDK/PostgREST transport emulator.
function adapter(execute, { failRead = false } = {}) {
  const calls = { reads: 0, writes: 0, rpc: 0 };
  return {
    calls,
    from(table) {
      assert.ok(['webhook_recepcion_mp', 'intento_pago'].includes(table));
      let operation = 'select', columns = '*', values, filters = [];
      const query = {
        select(value) { columns = value.split(',').map(x => identifier(x.trim())).join(','); return query; },
        insert(value) { operation = 'insert'; values = value; return query; },
        update(value) { operation = 'update'; values = value; return query; },
        eq(column, value) { filters.push(`${identifier(column)}=${literal(value)}`); return query; },
        maybeSingle() { return query.then(result => {
          if (result.error) return result;
          assert.ok(result.data.length <= 1, 'maybeSingle cardinality');
          return { data: result.data[0] ?? null, error: null };
        }); },
        then(resolve, reject) {
          try {
            if (operation === 'select') {
              calls.reads++;
              if (failRead && table === 'webhook_recepcion_mp') return Promise.resolve({ data: null, error: { message: 'injected receipt read failure' } }).then(resolve, reject);
            } else calls.writes++;
            const where = filters.length ? ' where ' + filters.join(' and ') : '';
            let sql;
            if (operation === 'select') sql = `select ${columns} from ${identifier(table)}${where}`;
            else if (operation === 'insert') sql = `insert into ${identifier(table)} (${Object.keys(values).map(identifier)}) values (${Object.values(values).map(literal)}) returning *`;
            else sql = `update ${identifier(table)} set ${Object.entries(values).map(([k,v]) => `${identifier(k)}=${literal(v)}`).join(',')}${where} returning *`;
            return Promise.resolve(execute(sql)).then(resolve, reject);
          } catch (error) { return Promise.reject(error).then(resolve, reject); }
        },
      };
      return query;
    },
    async rpc(name, params) {
      assert.equal(name, 'procesar_notificacion_intento_pago');
      calls.rpc++;
      return execute(`select * from public.procesar_notificacion_intento_pago(${literal(params.p_intento_pago_id)},${literal(params.p_estado_objetivo)})`);
    },
  };
}

test('disposable PostgreSQL normal webhook and receipt contracts', { skip: !enabled }, async t => {
  const started = performance.now();
  const name = 'mp-webhook-disposable-' + randomUUID();
  const container = docker('run', '--rm', '-d', '--name', name, '--network', 'none', '--pull', 'never',
    '--tmpfs', '/var/lib/postgresql/data:rw,mode=1777', '--user', 'postgres', '--entrypoint', 'sh', image,
    '-c', 'initdb -D /var/lib/postgresql/data/db --auth=trust >/dev/null && exec postgres -D /var/lib/postgresql/data/db -c listen_addresses= -c unix_socket_directories=/var/run/postgresql').trim();
  console.log(JSON.stringify({ event: 'created', name, container, image }));
  const args = db => ['--host', env.DOCKER_HOST, 'exec', '-i', container, 'psql', '-X', '-q', '-U', 'postgres', '-d', db, '-At', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose'];
  const raw = (db, input) => {
    try { return { code: 0, stdout: execFileSync('docker', args(db), { input, encoding: 'utf8', timeout: 30000, env, stdio: ['pipe','pipe','pipe'] }), stderr: '' }; }
    catch (error) { return { code: error.status ?? 1, stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? error.message) }; }
  };
  const sql = (db, input) => { const r = raw(db, input); assert.equal(r.code, 0, r.stderr); return r.stdout.trim(); };
  const asyncSql = (db, input) => new Promise(resolve => {
    const child = execFile('docker', args(db), { encoding: 'utf8', timeout: 30000, env }, (error, stdout, stderr) => resolve({ code: error ? 1 : 0, stdout, stderr }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
  let sequence = 0;
  const fixture = () => {
    const db = 'case_' + (++sequence);
    sql('postgres', `create database ${db} template webhook_template;`);
    const execute = query => {
      const r = raw(db, `set role service_role; with result as (${query}) select coalesce(jsonb_agg(result),'[]') from result;`);
      return r.code === 0 ? { data: JSON.parse(r.stdout), error: null } : { data: null, error: { code: r.stderr.match(/ERROR:\s+([0-9A-Z]{5}):/)?.[1], message: r.stderr } };
    };
    return { db, execute, snapshot: () => JSON.parse(sql(db, stateSql)) };
  };
  async function send(f, { tenant = 1, reference = id(4, tenant), failRead = false } = {}) {
    const client = adapter(f.execute, { failRead });
    const ts = String(Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', 'synthetic-secret').update(`id:12345;request-id:synthetic-request;ts:${ts};`).digest('hex');
    const req = { method: 'POST', query: { 'data.id': '12345' }, body: { type: 'payment', action: 'payment.updated', id: 987654, user_id: 41 + tenant, live_mode: true, data: { id: '12345' } }, headers: { 'x-request-id': 'synthetic-request', 'x-signature': `ts=${ts},v1=${signature}` } };
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; }, setHeader() {} };
    const previousFetch = globalThis.fetch;
    let fetches = 0;
    globalThis.fetch = async (url, options) => {
      fetches++;
      assert.equal(url, 'https://api.mercadopago.com/v1/payments/12345');
      assert.equal(options.headers.Authorization, 'Bearer synthetic-token');
      return { ok: true, json: async () => ({ id: 12345, status: 'approved', collector_id: 41 + tenant, live_mode: true, external_reference: reference }) };
    };
    try {
      await processMercadoPagoWebhook({ req, res, traceId: 'synthetic-request', store: { empresaId: id(1, tenant), mpUserId: 41 + tenant, liveMode: true, accessToken: 'synthetic-token', webhookSecret: 'synthetic-secret', previousWebhookSecret: null, acceptUnstampedAttempts: false }, policy: { devWebhookMode: false, lookupFallbackEnabled: false, maxSignatureAgeSeconds: 300 }, createSupabaseClient: () => client });
    } finally { globalThis.fetch = previousFetch; }
    return { status: res.statusCode, body: res.body, calls: client.calls, fetches };
  }
  function paid(f) {
    const state = f.snapshot();
    assert.equal(state.pedido[0].estado, 'pagado');
    assert.equal(state.pedido[0].intento_pago_consolidado_id, id(4));
    assert.equal(state.intento_pago[0].estado, 'aprobado');
    assert.equal(state.producto[0].stock, 33);
    assert.equal(state.producto[1].stock, 34);
    assert.equal(state.mp_test_recovery_proof.length, 0);
    return state;
  }
  try {
    docker('exec', container, 'sh', '-c', 'for i in $(seq 1 100); do pg_isready -U postgres >/dev/null 2>&1 && exit 0; sleep 0.1; done; exit 1');
    const identity = JSON.parse(docker('inspect', '--format', '{{json .}}', container));
    assert.equal(identity.HostConfig.NetworkMode, 'none');
    assert.equal(identity.HostConfig.PortBindings && Object.keys(identity.HostConfig.PortBindings).length || 0, 0);
    assert.ok(identity.Mounts.every(m => m.Type === 'tmpfs'), 'no host/volume mounts');
    console.log(JSON.stringify({ event: 'identity', configuredImage: identity.Config.Image, imageId: identity.Image, version: sql('postgres', 'select version()'), network: identity.HostConfig.NetworkMode, mounts: identity.Mounts, ports: identity.HostConfig.PortBindings }));
    sql('postgres', 'create database webhook_template;');
    sql('webhook_template', read('scripts/fixtures/mp-test-payment-recovery.sql'));
    for (const migration of ['20260416190000_mp_webhook_receipt_hardening.sql', '20261103120000_mercadopago_per_store_credentials.sql', '20261110120000_mp_webhook_receipt_store_isolation.sql', '20260410120000_mp_phase1_fix_consolidation_semantics.sql', '20260731160000_restrict_payment_rpc_execute.sql', '20261210040000_mp_test_late_reconciliation.sql']) {
      sql('webhook_template', read('supabase/migrations/' + migration));
    }
    const attemptMigration = read('supabase/migrations/20260306104035_b3_create_intento_pago.sql');
    sql('webhook_template', attemptMigration.slice(attemptMigration.indexOf('create or replace function public.intento_pago_assert_empresa_match'), attemptMigration.indexOf('-- 11. RLS')));
    sql('webhook_template', `alter role service_role bypassrls;
      grant select,insert,update on webhook_recepcion_mp,intento_pago to service_role;
      grant select on pedido to service_role;
      update pedido set creado_en=now()-interval '1 minute', expira_en=now()+interval '1 hour';
      update intento_pago set mp_user_id=42;
      insert into pedido(id,empresa_id,total,creado_en,expira_en) values ('${id(3,2)}','${id(1,2)}',34,now()-interval '1 minute',now()+interval '1 hour');
      insert into intento_pago(id,pedido_id,empresa_id,mp_user_id) values ('${id(4,2)}','${id(3,2)}','${id(1,2)}',43);
      insert into pedido_item(pedido_id,empresa_id,producto_id,cantidad) values ('${id(3,2)}','${id(1,2)}','${id(2,2)}',1);`);

    await t.test('foreign attempts leave complete business rows of BOTH tenants unchanged', async () => {
      for (const tenant of [1, 2]) {
        const f = fixture(), before = f.snapshot();
        const result = await send(f, { tenant, reference: id(4, tenant === 1 ? 2 : 1) });
        assert.equal(result.status, 200);
        assert.equal(result.body.reason, 'intento_de_otra_tienda');
        const after = f.snapshot();
        assert.equal(after.webhook_recepcion_mp.length, 1);
        assert.equal(after.webhook_recepcion_mp[0].estado, 'absorbido');
        delete before.webhook_recepcion_mp; delete after.webhook_recepcion_mp;
        assert.deepEqual(after, before);
        assert.equal(result.calls.rpc, 0);
      }
    });
    await t.test('fresh signed approved handler consolidates exact attempt once; terminal duplicate inert', async () => {
      const f = fixture();
      const result = await send(f);
      assert.equal(result.status, 200);
      assert.equal(result.body.reason, 'payment_processed');
      const after = paid(f);
      assert.equal(after.webhook_recepcion_mp[0].estado, 'procesado');
      const duplicate = await send(f);
      assert.equal(duplicate.body.reason, 'duplicate_delivery');
      assert.equal(duplicate.fetches, 0);
      assert.equal(duplicate.calls.rpc, 0);
      assert.deepEqual(f.snapshot(), after);
    });
    await t.test('deduplication read failure: 500 no writes, healthy retry once, terminal inert', async () => {
      const f = fixture();
      sql(f.db, `insert into webhook_recepcion_mp(empresa_id,x_request_id,provider_event_id,payment_id,signature_ts,trace_id,verification_mode) values ('${id(1)}','synthetic-request','987654','12345',1,'seed','signature');`);
      const before = f.snapshot();
      const failure = await send(f, { failRead: true });
      assert.equal(failure.status, 500);
      assert.deepEqual(failure.body, { error: 'webhook_receipt_lookup_failed' });
      assert.equal(failure.fetches, 0);
      assert.equal(failure.calls.rpc, 0);
      assert.deepEqual(f.snapshot(), before, 'including receipts, dates and xmin: no persisted writes');
      assert.equal((await send(f)).body.reason, 'payment_processed');
      const after = paid(f);
      assert.equal((await send(f)).body.reason, 'duplicate_delivery');
      assert.deepEqual(f.snapshot(), after);
    });
    await t.test('receipt uniqueness isolates both tenant keys and NULL legacy keys atomically', () => {
      const f = fixture();
      const insert = (company, request, event) => `insert into webhook_recepcion_mp(empresa_id,x_request_id,provider_event_id,payment_id,signature_ts,trace_id,verification_mode) values (${literal(company)},${literal(request)},${literal(event)},'12345',1,'seed','signature');`;
      for (const company of [id(1), id(1,2), null]) sql(f.db, insert(company, 'shared', 'shared-event'));
      assert.equal(f.snapshot().webhook_recepcion_mp.length, 3);
      for (const company of [id(1), id(1,2), null]) {
        for (const [request, event] of [['shared', 'other-event'], ['other-request', 'shared-event']]) {
          const before = f.snapshot();
          const result = raw(f.db, insert(company, request, event));
          assert.equal(result.code, 3, result.stderr);
          assert.match(result.stderr, /23505/);
          assert.deepEqual(f.snapshot(), before);
        }
      }
    });
    await t.test('normal public RPC repeated and concurrent same attempt decrements stock only once', async () => {
      const f = fixture();
      const call = `set role service_role; select row_to_json(r) from public.procesar_notificacion_intento_pago('${id(4)}','aprobado') r;`;
      const blocker = asyncSql(f.db, `begin; select 1 from intento_pago where id='${id(4)}' for update; select pg_sleep(2); ${call} commit;`);
      let observed = false;
      for (let n = 0; n < 20; n++) {
        const r = await asyncSql(f.db, "select count(*) from pg_stat_activity where datname=current_database() and wait_event='PgSleep' and pid<>pg_backend_pid()");
        assert.equal(r.code, 0, r.stderr);
        if (r.stdout.trim() !== '0') { observed = true; break; }
      }
      assert.ok(observed, 'first session actually owns attempt lock');
      const competing = asyncSql(f.db, call);
      let waiting = false;
      for (let n = 0; n < 20; n++) {
        const r = await asyncSql(f.db, "select count(*) from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and pid<>pg_backend_pid()");
        assert.equal(r.code, 0, r.stderr);
        if (r.stdout.trim() !== '0') { waiting = true; break; }
      }
      const results = await Promise.all([blocker, competing]);
      assert.ok(waiting, 'second session actually overlaps and waits on database lock');
      for (const r of results) {
        assert.equal(r.code, 0, r.stderr);
        const row = JSON.parse(r.stdout.trim().split('\n').at(-1));
        assert.equal(row.ok, true);
        assert.equal(row.pedido_estado_final, 'pagado');
        assert.equal(row.intento_pago_consolidado_id, id(4));
      }
      const after = paid(f);
      assert.equal(JSON.parse(sql(f.db, call)).ok, true);
      assert.deepEqual(f.snapshot(), after);
    });
  } finally {
    assert.equal(docker('stop', '--timeout', '1', container).trim(), container);
    let remaining = container;
    for (let n = 0; n < 30; n++) {
      remaining = docker('ps', '-a', '--no-trunc', '--filter', `id=${container}`, '--format', '{{.ID}}').trim();
      if (!remaining) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(remaining, '', 'created --rm container removed within bounded cleanup wait');
    console.log(JSON.stringify({ event: 'cleanup', container, remaining, elapsedMs: Math.round(performance.now() - started) }));
  }
});
