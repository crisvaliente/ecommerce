import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import * as path from 'node:path';
import { readFile } from 'node:fs/promises';
import { generateCredentialKeyPair } from '../src/lib/mercadoPagoCredentials.ts';
import * as core from './lib/mp-credentials.mjs';
import * as replacement from './lib/mp-credentials-replace.mjs';

const tenant = '11111111-1111-4111-8111-111111111111';
const state = { row: { empresa_id: tenant, mp_user_id: 42, live_mode: false, estado: 'activo', key_version: 1,
  access_token_enc: 'v1:A:B:old-token:D', webhook_secret_enc: 'v1:A:B:old-secret:D', webhook_key: 'a'.repeat(43),
  previous_webhook_secret_enc: null, previous_secret_valid_until: null,
  creado_en: '2026-01-01T00:00:00.000Z', actualizado_en: '2026-01-01T00:00:00.000Z', rotado_en: null }, version: '10' };
const pair = generateCredentialKeyPair();
const args = ['rotate-test', '--empresa', tenant, '--mode', 'test', '--target', 'local', '--current-seller', '42', '--new-seller', '42', '--key-version', '1', '--expected-state', replacement.stateDigest(state), '--backup-file', '/private/rollback.json', '--public-key-file', '/public.pem'];
async function cli(argv, { providerError = false, snapshot, body = { id: 42, site_id: 'MLU', tags: ['test_user'] } } = {}) {
  let source = await readFile(new URL('./mp-credentials.mjs', import.meta.url), 'utf8');
  source = source.replace(/import[\s\S]*?from ["'][^"']+["'];/g, '').replaceAll('import.meta.url', '"file:///repo/scripts/mp-credentials.mjs"').replace('\nmain().catch(', '\nawait main().catch(');
  const counts = { reads: 0, writes: 0, fetch: 0, sql: 0, mutations: 0 };
  const stdout = [], stderr = [], files = new Map(); let exit = 0;
  if (snapshot) files.set('/private/rollback.json', JSON.stringify(snapshot));
  const fsPromises = {
    open: async p => ({ stat: async () => ({ isFile: () => true, mode: 0o600, uid: 1000, size: 1000 }), readFile: async () => files.get(p), close: async () => {} }),
    realpath: async p => p,
    stat: async () => ({ isDirectory: () => true, mode: 0o700, uid: 1000 }),
    readFile: async p => { counts.reads++; return p === '/public.pem' ? pair.publicKeyPem : files.get(p); },
    writeFile: async (p, value) => { counts.writes++; files.set(p, value); },
    chmod: async () => {}, rm: async () => {}, mkdtemp: async () => '/scratch',
  };
  await vm.runInNewContext(`(async () => { ${source} })()`, {
    ...core, ...replacement, path, fsPromises, os: { tmpdir: () => '/scratch', userInfo: () => ({ uid: 1000 }) },
    fileURLToPath: () => '/repo/scripts/mp-credentials.mjs',
    process: { argv: ['node', 'cli', ...argv], getuid: () => 1000, stdin: (async function* () { yield Buffer.from('fixture-token\nfixture-signature\n'); })(), exit: code => { exit = code; } },
    Buffer, console: { log: s => stdout.push(s), error: s => stderr.push(s) },
    execFile: () => assert.fail('no remote executable'),
    fetch: async () => { counts.fetch++; if (providerError) throw new Error('fixture-token'); return { status: 200, json: async () => body }; },
    runLocalSql: async ({ sqlFilePath }) => { counts.sql++; const sql = files.get(sqlFilePath); if (sql.includes('FOR UPDATE')) { counts.mutations++; return { code: 0, stdout: '' }; } return { code: 0, stdout: JSON.stringify(state) }; },
  });
  return { stdout, stderr, exit, counts, backups: files.has('/private/rollback.json') ? 1 : 0 };
}

test('public CLI rejects unsafe input before ALL IO and emits fixed errors', async () => {
  for (const argv of [args.map(x => x === 'local' ? 'linked' : x), args.map(x => x === 'test' ? 'live' : x), [...args, '--token', 'fixture-token']]) {
    const result = await cli(argv);
    assert.equal(result.exit, 2);
    assert.deepEqual(result.stdout, []);
    assert.deepEqual(result.stderr, ['usage error: invalid_replacement_arguments']);
    assert.deepEqual(result.counts, { reads: 0, writes: 0, fetch: 0, sql: 0, mutations: 0 });
  }
});

test('public CLI reaches guarded local SQL through fake IO and never outputs route/ciphertext', async () => {
  const result = await cli(args);
  assert.equal(result.exit, 0);
  assert.deepEqual(result.stderr, []);
  assert.deepEqual(result.stdout, ['TEST credentials updated; rollback snapshot saved.']);
  assert.equal(result.counts.mutations, 1);
  assert.equal(result.counts.fetch, 1);
});

test('public CLI inspect exposes only identity/version/digest and restore needs no plaintext/provider', async () => {
  const inspected = await cli(['inspect-test', '--empresa', tenant, '--mode', 'test', '--target', 'local']);
  assert.equal(inspected.exit, 0);
  assert.deepEqual(inspected.stdout, [`TEST seller: 42; key_version: 1; state: ${replacement.stateDigest(state)}`]);
  assert.equal(inspected.counts.fetch, 0);
  const restoreArgs = args.slice(0, -2).map((x, i) => i === 0 ? 'restore-test' : i === 10 ? '41' : x);
  const restored = await cli(restoreArgs, { snapshot: { format: 1, before: { ...state.row, mp_user_id: 41 }, after: state.row } });
  assert.equal(restored.exit, 0);
  assert.deepEqual(restored.stdout, ['TEST credentials restored; revision advanced.']);
  assert.deepEqual(restored.stderr, []);
  assert.equal(restored.counts.fetch, 0);
  assert.equal(restored.counts.mutations, 1);
});

test('public CLI rejects invalid tags and identity without mutation or rollback backup', async () => {
  for (const body of [
    ...[undefined, null, 'test_user', {}, [], ['not_test_user']].map(tags => ({ id: 42, site_id: 'MLU', test_user: true, tags })),
    { id: 99, site_id: 'MLU', tags: ['test_user'] },
    { id: 42, site_id: 'MLA', tags: ['test_user'] },
  ]) {
    const result = await cli(args, { body });
    assert.equal(result.exit, 1);
    assert.deepEqual(result.stdout, []);
    assert.deepEqual(result.stderr, ['replacement_failed']);
    assert.equal(result.counts.mutations, 0);
    assert.equal(result.backups, 0);
  }
});

test('public CLI suppresses provider exception contents and leaves state untouched', async () => {
  const result = await cli(args, { providerError: true });
  assert.equal(result.exit, 1);
  assert.deepEqual(result.stdout, []);
  assert.deepEqual(result.stderr, ['replacement_failed']);
  assert.equal(result.counts.mutations, 0);
});
