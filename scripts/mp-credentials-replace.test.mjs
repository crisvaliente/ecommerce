import assert from 'node:assert/strict';
import test from 'node:test';
import { generateCredentialKeyPair, openCredential } from '../src/lib/mercadoPagoCredentials.ts';
import { parseReplacementArgs, runReplacement, stateDigest, buildMutationSql } from './lib/mp-credentials-replace.mjs';

const tenant = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const pair = generateCredentialKeyPair(); // Ephemeral fixtures only, never files.
const row = { empresa_id: tenant, mp_user_id: 42, live_mode: false, estado: 'activo', key_version: 1,
  access_token_enc: 'v1:A:B:old-token:D', webhook_secret_enc: 'v1:A:B:old-secret:D', webhook_key: 'a'.repeat(43),
  previous_webhook_secret_enc: null, previous_secret_valid_until: null,
  creado_en: '2026-01-01T00:00:00.000Z', actualizado_en: '2026-01-01T00:00:00.000Z', rotado_en: null };
function fixture({ initialTenant = tenant, ...overrides } = {}) {
  let current = { row: { ...row, empresa_id: initialTenant }, version: '10' };
  const files = new Map();
  const counts = { stdin: 0, fetch: 0, sql: 0, mutations: 0, writes: 0 };
  const h = {
    files, counts, get current() { return current; },
    options: {
      command: 'rotate-test', empresaId: initialTenant, mode: 'test', target: 'local', currentSeller: 42, newSeller: 42,
      keyVersion: 1, expectedState: stateDigest(current), backupFile: '/private/rollback.json', publicKeyFile: '/public.pem',
      repoRoot: '/repo',
      readStdinLines: async () => { counts.stdin++; return ['fixture-token', 'fixture-signature']; },
      fetchImpl: async (_url, init) => { counts.fetch++; assert.equal(init.redirect, 'error'); assert.ok(init.signal); return { status: 200, json: async () => ({ id: 42, site_id: 'MLU', tags: ['test_user'] }) }; },
      fs: {
        open: async p => ({ stat: async () => ({ isFile: () => true, mode: 0o600, uid: 1000, size: 1000 }), readFile: async () => files.get(p), close: async () => {} }),
        realpath: async p => p,
        stat: async () => ({ isDirectory: () => true, mode: 0o700, uid: 1000 }),
        readFile: async p => p === '/public.pem' ? pair.publicKeyPem : files.get(p),
        writeFile: async (p, value, opts) => { assert.equal(opts.flag, 'wx'); assert.equal(opts.mode, 0o600); if (files.has(p)) throw new Error('exists'); counts.writes++; files.set(p, value); },
      },
      uid: 1000,
      // SQL model checks the supplied CAS plan; SQL text gets separate structural assertions.
      executeSql: async (sql, plan) => {
        counts.sql++;
        if (!plan) return { code: 0, stdout: JSON.stringify(current) };
        counts.mutations++;
        if (stateDigest(current) !== plan.expectedState) return { code: 1 };
        current = { row: { ...plan.after }, version: String(Number(current.version) + 1) };
        return { code: 0, stdout: '' };
      },
      ...overrides,
    },
  };
  return h;
}
const argv = ['rotate-test', '--empresa', tenant, '--mode', 'test', '--target', 'local', '--current-seller', '42', '--new-seller', '42', '--key-version', '1', '--expected-state', 'a'.repeat(64), '--backup-file', '/private/rollback.json', '--public-key-file', '/public.pem'];

test('users/me tags contract accepts tags-only TEST identity', async () => {
  const h = fixture({ fetchImpl: async () => ({ status: 200, json: async () => ({ id: 42, site_id: 'MLU', tags: ['test_user'] }) }) });
  assert.equal(await runReplacement(h.options), 'TEST credentials updated; rollback snapshot saved.');
  assert.equal(h.counts.mutations, 1);
  assert.equal(h.files.size, 1);
});

test('users/me tags contract rejects missing/non-array/untagged identities without mutation', async () => {
  for (const tags of [undefined, null, 'test_user', { test_user: true }, [], ['not_test_user'], [true]]) {
    const h = fixture({ fetchImpl: async () => ({ status: 200, json: async () => ({ id: 42, site_id: 'MLU', test_user: true, tags }) }) });
    const before = stateDigest(h.current);
    await assert.rejects(() => runReplacement(h.options), { message: 'replacement_failed' });
    assert.equal(h.counts.mutations, 0);
    assert.equal(h.counts.writes, 0);
    assert.equal(h.files.size, 0);
    assert.equal(stateDigest(h.current), before);
  }
});

test('replacement parser refuses live/linked, duplicate flags, secrets and implicit seller transitions', () => {
  assert.equal(parseReplacementArgs(argv).command, 'rotate-test');
  for (const args of [argv.map(x => x === 'test' ? 'live' : x), argv.map(x => x === 'local' ? 'linked' : x), [...argv, '--token', 'private'], [...argv, '--mode', 'test'], argv.map((x,i) => i === 10 ? '43' : x)]) {
    assert.throws(() => parseReplacementArgs(args));
  }
});

test('same-seller rotation seals new input, preserves route/history/keypair, and restores with a fresh state', async () => {
  const h = fixture();
  const result = await runReplacement(h.options);
  assert.equal(result, 'TEST credentials updated; rollback snapshot saved.');
  const snapshot = JSON.parse(h.files.get('/private/rollback.json'));
  assert.ok(!JSON.stringify(snapshot).includes('fixture-token'));
  assert.ok(!JSON.stringify(snapshot).includes('fixture-signature'));
  assert.ok(h.current.row.webhook_key === row.webhook_key, 'route unchanged (redacted)');
  assert.equal(h.current.row.key_version, row.key_version);
  assert.equal(Date.parse(h.current.row.creado_en), Date.parse(row.creado_en));
  assert.equal(openCredential({ privateKeyPem: pair.privateKeyPem, sealed: h.current.row.access_token_enc, empresaId: tenant, field: 'access_token', keyVersion: 1 }), 'fixture-token');
  await runReplacement({ ...h.options, command: 'restore-test', expectedState: stateDigest(h.current) });
  assert.ok(h.current.row.access_token_enc === row.access_token_enc, 'prior envelope restored (redacted)');
  assert.equal(h.current.row.mp_user_id, 42);
  assert.notEqual(h.current.row.actualizado_en, snapshot.before.actualizado_en);
  await assert.rejects(() => runReplacement({ ...h.options, command: 'restore-test', expectedState: stateDigest(h.current) }));
});

test('seller transition must be explicit and validates TEST MLU identity, never prefixes', async () => {
  const h = fixture({ command: 'switch-seller-test', newSeller: 99, fetchImpl: async () => ({ status: 200, json: async () => ({ id: 99, site_id: 'MLU', tags: ['test_user'] }) }) });
  await runReplacement(h.options);
  assert.equal(h.current.row.mp_user_id, 99);
  await runReplacement({ ...h.options, command: 'restore-test', currentSeller: 99, newSeller: 42, expectedState: stateDigest(h.current) });
  assert.equal(h.current.row.mp_user_id, 42);
});

test('invalid identity, IO, stale state and cross-tenant targets never mutate state or create backup', async () => {
  for (const override of [
    { empresaId: other }, { mode: 'live' }, { target: 'linked' }, { keyVersion: 2 }, { currentSeller: 99 },
    { expectedState: '0'.repeat(64) }, { newSeller: 99 }, { command: 'switch-seller-test' },
    ...[{ id: 99, site_id: 'MLU', tags: ['test_user'] }, { id: 42, site_id: 'MLA', tags: ['test_user'] }, { id: 42, site_id: 'MLU', tags: [] }, { id: '42', site_id: 'MLU', tags: ['test_user'] }].map(body => ({ fetchImpl: async () => ({ status: 200, json: async () => body }) })),
    { fetchImpl: async () => { throw new Error('fixture-token'); } },
  ]) {
    const h = fixture(override);
    const before = stateDigest(h.current);
    await assert.rejects(() => runReplacement(h.options), e => !e.message.includes('fixture-token'));
    assert.equal(stateDigest(h.current), before);
    assert.equal(h.counts.mutations, 0);
    assert.equal(h.files.size, 0);
    assert.equal(h.counts.writes, 0);
  }
});

test('existing backup/symlinked directory fails closed; concurrent SQL update is not overwritten', async () => {
  const existing = fixture();
  existing.files.set('/private/rollback.json', 'existing');
  await assert.rejects(() => runReplacement(existing.options));
  assert.equal(existing.current.version, '10');
  const symlink = fixture();
  symlink.options.fs.realpath = async () => '/elsewhere';
  await assert.rejects(() => runReplacement(symlink.options));
  assert.equal(symlink.current.version, '10');
  const race = fixture();
  const read = race.options.executeSql;
  race.options.executeSql = async (sql, plan) => {
    if (plan) race.current.version = '12'; // Another writer commits after our read.
    return read(sql, plan);
  };
  await assert.rejects(() => runReplacement(race.options), { message: 'replacement_failed' });
  assert.equal(race.current.version, '12', 'concurrent revision survives');
  assert.ok(race.current.row.access_token_enc === row.access_token_enc, 'no credential overwrite');
  assert.equal(race.files.size, 1, 'recoverable backup remains after failed CAS');
});

test('restore refuses cross-tenant snapshots and newer state, without stdin or provider calls', async () => {
  const h = fixture();
  await runReplacement(h.options);
  const counts = { ...h.counts };
  for (const change of [s => { s.before.empresa_id = other; }, s => { s.after.mp_user_id = 99; }]) {
    const original = h.files.get('/private/rollback.json');
    const snapshot = JSON.parse(original); change(snapshot);
    h.files.set('/private/rollback.json', JSON.stringify(snapshot));
    await assert.rejects(() => runReplacement({ ...h.options, command: 'restore-test', expectedState: stateDigest(h.current) }));
    h.files.set('/private/rollback.json', original);
  }
  h.current.row.actualizado_en = '2027-01-01T00:00:00.000Z';
  await assert.rejects(() => runReplacement({ ...h.options, command: 'restore-test', expectedState: stateDigest(h.current) }));
  assert.equal(h.counts.stdin, counts.stdin);
  assert.equal(h.counts.fetch, counts.fetch);
});

test('private snapshot permissions, owner, inactive/live state and provider HTTP errors fail closed', async () => {
  for (const stat of [{ mode: 0o755, uid: 1000 }, { mode: 0o700, uid: 999 }]) {
    const h = fixture();
    h.options.fs.stat = async () => ({ isDirectory: () => true, ...stat });
    await assert.rejects(() => runReplacement(h.options));
    assert.equal(h.current.version, '10');
    assert.equal(h.counts.fetch, 0);
  }
  for (const patch of [{ live_mode: true }, { estado: 'inactivo' }]) {
    const h = fixture(); Object.assign(h.current.row, patch);
    h.options.expectedState = stateDigest(h.current);
    await assert.rejects(() => runReplacement(h.options));
    assert.equal(h.counts.fetch, 0);
    assert.equal(h.counts.writes, 0);
  }
  const http = fixture({ fetchImpl: async () => ({ status: 401, json: () => assert.fail('do not parse failure body') }) });
  await assert.rejects(() => runReplacement(http.options));
  assert.equal(http.current.version, '10');
  const restore = fixture(); await runReplacement(restore.options);
  restore.options.fs.open = async () => ({ stat: async () => ({ isFile: () => true, mode: 0o644, uid: 1000, size: 1000 }), close: async () => {} });
  await assert.rejects(() => runReplacement({ ...restore.options, command: 'restore-test', expectedState: stateDigest(restore.current) }));
  assert.equal(restore.current.version, '11');
});

test('two tenants rotate independently and cannot use each other\'s rollback', async () => {
  const a = fixture(), b = fixture({ initialTenant: other });
  await runReplacement(a.options);
  const aState = stateDigest(a.current);
  await runReplacement(b.options);
  assert.equal(stateDigest(a.current), aState);
  assert.equal(b.current.row.empresa_id, other);
  b.files.set('/private/rollback.json', a.files.get('/private/rollback.json'));
  await assert.rejects(() => runReplacement({ ...b.options, command: 'restore-test', expectedState: stateDigest(b.current) }));
  assert.equal(stateDigest(a.current), aState);
  assert.equal(b.current.version, '11');
});

test('users/me deadline includes stalled body parsing', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let started;
  const bodyStarted = new Promise(resolve => { started = resolve; });
  const h = fixture({ fetchImpl: async () => ({ status: 200, json: () => { started(); return new Promise(() => {}); } }) });
  const rejection = assert.rejects(() => runReplacement(h.options), { message: 'replacement_failed' });
  await bodyStarted;
  t.mock.timers.tick(8001);
  await rejection;
  assert.equal(h.current.version, '10');
  assert.equal(h.files.size, 0);
});

test('state digests preserve PostgreSQL microseconds and normalize timezone spelling', () => {
  const state = { row: { ...row, actualizado_en: '2026-01-01T00:00:00.123456+00:00' }, version: '10' };
  const changed = { row: { ...state.row, actualizado_en: '2026-01-01T00:00:00.123457Z' }, version: '10' };
  assert.notEqual(stateDigest(state), stateDigest(changed));
  assert.equal(stateDigest(state), stateDigest({ ...state, row: { ...state.row, actualizado_en: '2025-12-31T21:00:00.123456-03:00' } }));
});

test('SQL locks and CAS checks full row plus xmin, updates only tenant config, and checks exactly one row', () => {
  const sql = buildMutationSql({ before: row, after: { ...row, mp_user_id: 99 }, version: '10' });
  for (const fragment of ['begin;', 'FOR UPDATE', 'xmin::text', 'jsonb_populate_record', 'ROW_COUNT', 'n <> 1', 'commit;', 'live_mode = false', "estado = 'activo'"]) assert.ok(sql.includes(fragment), fragment);
  assert.ok(!/intento_pago|pedido|webhook_recepcion|delete |insert /i.test(sql));
  assert.equal((sql.match(/UPDATE public.empresa_mercadopago/g) ?? []).length, 1);
});
