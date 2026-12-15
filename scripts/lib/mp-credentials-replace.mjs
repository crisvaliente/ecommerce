import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import * as path from 'node:path';
import { sealCredential } from '../../src/lib/mercadoPagoCredentials.ts';
import { OperationError, UsageError } from './mp-credentials.mjs';

export const replacementCommands = new Set(['inspect-test', 'rotate-test', 'switch-seller-test', 'restore-test']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const digest = /^[a-f0-9]{64}$/;
const positive = x => Number.isSafeInteger(x) && x > 0;
const fail = () => { throw new OperationError('replacement_failed'); };
const requireThat = value => { if (!value) fail(); };
const fields = ['empresa_id', 'mp_user_id', 'live_mode', 'webhook_key', 'access_token_enc', 'webhook_secret_enc', 'previous_webhook_secret_enc', 'previous_secret_valid_until', 'key_version', 'estado', 'creado_en', 'actualizado_en', 'rotado_en'];
const times = ['creado_en', 'actualizado_en', 'rotado_en', 'previous_secret_valid_until'];

function timestamp(value) {
  requireThat(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value));
  const fraction = value.match(/\.(\d{1,6})(?:Z|[+-]\d{2}:\d{2})$/)?.[1] ?? '';
  // PostgreSQL has microsecond precision. Date alone silently truncates it,
  // breaking CAS for existing now()-stamped rows and hiding concurrent changes.
  return `${new Date(value).toISOString().slice(0, 19)}.${fraction.padEnd(6, '0')}Z`;
}
function normalized(row) {
  requireThat(row && Object.keys(row).length === fields.length && fields.every(k => Object.hasOwn(row, k)));
  const result = {};
  for (const k of [...fields].sort()) {
    result[k] = times.includes(k) && row[k] !== null ? timestamp(row[k]) : row[k];
  }
  return result;
}
export function stateDigest(state) {
  return createHash('sha256').update(JSON.stringify({ row: normalized(state.row), version: state.version })).digest('hex');
}

function validateOptions(o) {
  requireThat(replacementCommands.has(o.command) && uuid.test(o.empresaId) && o.mode === 'test' && o.target === 'local');
  if (o.command === 'inspect-test') return;
  requireThat(positive(o.currentSeller) && positive(o.newSeller) && positive(o.keyVersion) && digest.test(o.expectedState));
  requireThat(typeof o.backupFile === 'string' && path.isAbsolute(o.backupFile));
  if (o.command !== 'restore-test') requireThat(typeof o.publicKeyFile === 'string' && o.publicKeyFile.length > 0);
  if (o.command === 'rotate-test') requireThat(o.currentSeller === o.newSeller);
  if (o.command === 'switch-seller-test') requireThat(o.currentSeller !== o.newSeller);
}

// Kept separate from the legacy set/keygen parser: no sibling-command changes.
export function parseReplacementArgs(argv) {
  try {
    const [command, ...rest] = argv;
    const keys = { '--empresa': 'empresaId', '--mode': 'mode', '--target': 'target' };
    if (command !== 'inspect-test') Object.assign(keys, {
      '--current-seller': 'currentSeller', '--new-seller': 'newSeller', '--key-version': 'keyVersion',
      '--expected-state': 'expectedState', '--backup-file': 'backupFile',
      ...(command === 'restore-test' ? {} : { '--public-key-file': 'publicKeyFile' }),
    });
    const o = { command };
    for (let i = 0; i < rest.length; i += 2) {
      const key = keys[rest[i]], value = rest[i + 1];
      requireThat(key && !Object.hasOwn(o, key) && typeof value === 'string' && value.length && !value.startsWith('--'));
      o[key] = ['currentSeller', 'newSeller', 'keyVersion'].includes(key) ? (/^[1-9]\d*$/.test(value) ? Number(value) : NaN) : value;
    }
    validateOptions(o);
    return o;
  } catch { throw new UsageError('invalid_replacement_arguments'); }
}

const literal = value => `'${String(value).replaceAll("'", "''")}'`;
const record = row => `to_jsonb(jsonb_populate_record(NULL::public.empresa_mercadopago, ${literal(JSON.stringify(row))}::jsonb))`;
export function buildMutationSql({ before, after, version }) {
  return `begin;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '10s';
DO $replacement$
DECLARE r jsonb; v text; n integer;
BEGIN
  SELECT to_jsonb(t), t.xmin::text INTO r, v FROM public.empresa_mercadopago t
    WHERE empresa_id = ${literal(before.empresa_id)}::uuid AND live_mode = false AND estado = 'activo' FOR UPDATE;
  IF r IS DISTINCT FROM ${record(before)} OR v IS DISTINCT FROM ${literal(version)} THEN
    RAISE EXCEPTION 'stale credential state';
  END IF;
  UPDATE public.empresa_mercadopago SET
    mp_user_id = ${literal(after.mp_user_id)}::bigint,
    access_token_enc = ${literal(after.access_token_enc)}, webhook_secret_enc = ${literal(after.webhook_secret_enc)},
    actualizado_en = ${literal(after.actualizado_en)}::timestamptz, rotado_en = ${literal(after.rotado_en)}::timestamptz
    WHERE empresa_id = ${literal(before.empresa_id)}::uuid AND live_mode = false AND estado = 'activo';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'credential row count'; END IF;
END;
$replacement$;
commit;
`;
}

// Same guarded local adapter as set; no DB URL, linked target or provider secret in argv.
async function execute(o, sql, plan) {
  if (o.executeSql) return o.executeSql(sql, plan);
  const dir = await o.fs.mkdtemp();
  const file = path.join(dir, 'replacement.sql');
  try {
    await o.fs.chmod(dir, 0o700);
    await o.fs.writeFile(file, sql, { mode: 0o600, flag: 'wx' });
    return await o.runSql({ target: 'local', sqlFilePath: file });
  } finally {
    await o.fs.rm(file).catch(() => {});
    await o.fs.rm(dir, { recursive: true }).catch(() => {});
  }
}

function validateRow(row, empresaId) {
  const r = normalized(row);
  requireThat(r.empresa_id === empresaId && r.live_mode === false && r.estado === 'activo' && positive(r.mp_user_id) && positive(r.key_version) && r.key_version <= 32767);
  const sealed = /^v1:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/;
  requireThat(sealed.test(r.access_token_enc) && sealed.test(r.webhook_secret_enc) && /^[A-Za-z0-9_-]{43}$/.test(r.webhook_key));
  requireThat((r.previous_webhook_secret_enc === null && r.previous_secret_valid_until === null) ||
    (sealed.test(r.previous_webhook_secret_enc) && r.previous_secret_valid_until !== null));
  return r;
}

async function privateDirectory(o) {
  const dir = path.dirname(o.backupFile);
  const resolved = path.resolve(dir), repo = path.resolve(o.repoRoot);
  requireThat(resolved !== repo && !resolved.startsWith(`${repo}${path.sep}`));
  requireThat(await o.fs.realpath(dir) === resolved);
  const stat = await o.fs.stat(dir);
  requireThat(stat.isDirectory() && (stat.mode & 0o777) === 0o700 && stat.uid === o.uid);
}
async function readSnapshot(o) {
  const handle = await o.fs.open(o.backupFile, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    requireThat(stat.isFile() && (stat.mode & 0o777) === 0o600 && stat.uid === o.uid && stat.size <= 65536);
    return JSON.parse(await handle.readFile('utf8'));
  } finally { await handle.close(); }
}

async function identity(o, accessToken) {
  // Both response headers and body are inside a bounded deadline; abort alone
  // is not enough for an injected/non-cooperative fetch implementation.
  const controller = new AbortController();
  let timer;
  try {
    const request = (async () => {
      const response = await o.fetchImpl('https://api.mercadopago.com/users/me', {
        headers: { Authorization: `Bearer ${accessToken}` }, redirect: 'error', signal: controller.signal,
      });
      requireThat(response.status === 200);
      const body = await response.json();
      requireThat(positive(body?.id) && body.id === o.newSeller && body.site_id === 'MLU' && Array.isArray(body.tags) && body.tags.includes('test_user'));
    })();
    await Promise.race([request, new Promise((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new OperationError('replacement_failed')); }, 8000);
    })]);
  } finally { clearTimeout(timer); controller.abort(); }
}

export async function runReplacement(o) {
  try {
    validateOptions(o); // Also guard direct callers, before IO.
    const result = await execute(o, `SELECT jsonb_build_object('row', to_jsonb(t), 'version', t.xmin::text)::text FROM public.empresa_mercadopago t WHERE empresa_id = ${literal(o.empresaId)}::uuid AND live_mode = false AND estado = 'activo';\n`);
    requireThat(result.code === 0);
    const state = JSON.parse(result.stdout.trim());
    state.row = validateRow(state.row, o.empresaId);
    requireThat(typeof state.version === 'string' && /^\d+$/.test(state.version));
    const expectedState = stateDigest(state);
    if (o.command === 'inspect-test') return `TEST seller: ${state.row.mp_user_id}; key_version: ${state.row.key_version}; state: ${expectedState}`;
    requireThat(expectedState === o.expectedState && state.row.mp_user_id === o.currentSeller && state.row.key_version === o.keyVersion);
    await privateDirectory(o);
    const before = state.row;
    let after;
    if (o.command === 'restore-test') {
      const snapshot = await readSnapshot(o);
      requireThat(snapshot.format === 1);
      const old = validateRow(snapshot.before, o.empresaId), post = validateRow(snapshot.after, o.empresaId);
      requireThat(JSON.stringify(post) === JSON.stringify(before) && old.mp_user_id === o.newSeller);
      // Snapshot may change only the same narrow fields as a replacement.
      const mutable = ['mp_user_id', 'access_token_enc', 'webhook_secret_enc', 'actualizado_en', 'rotado_en'];
      requireThat(fields.filter(k => !mutable.includes(k)).every(k => old[k] === post[k]));
      after = { ...old };
    } else {
      const lines = await o.readStdinLines();
      requireThat(Array.isArray(lines));
      const nonEmpty = lines.map(s => s.trim()).filter(Boolean);
      requireThat(nonEmpty.length === 2 && nonEmpty.every(s => Buffer.byteLength(s) <= 4096));
      const [accessToken, webhookSecret] = nonEmpty;
      await identity(o, accessToken);
      const publicKeyPem = await o.fs.readFile(o.publicKeyFile, 'utf8');
      const seal = (plaintext, field) => sealCredential({ publicKeyPem, plaintext, empresaId: o.empresaId, field, keyVersion: before.key_version });
      after = { ...before, mp_user_id: o.newSeller, access_token_enc: seal(accessToken, 'access_token'), webhook_secret_enc: seal(webhookSecret, 'webhook_secret') };
    }
    // Never restore an old revision marker: prevents tool-driven ABA/stale rollback.
    const now = new Date(Math.max(Date.now(), Date.parse(before.actualizado_en) + 1)).toISOString();
    after.actualizado_en = now; after.rotado_en = now;
    after = normalized(after);
    if (o.command !== 'restore-test') {
      // Atomic exclusive creation rejects existing files and final-component symlinks;
      // private canonical parent prevents other users swapping path components.
      await o.fs.writeFile(o.backupFile, JSON.stringify({ format: 1, before, after }), { mode: 0o600, flag: 'wx', flush: true });
    }
    const mutation = await execute(o, buildMutationSql({ before, after, version: state.version }), { expectedState, after });
    requireThat(mutation.code === 0);
    return o.command === 'restore-test' ? 'TEST credentials restored; revision advanced.' : 'TEST credentials updated; rollback snapshot saved.';
  } catch { fail(); } // Never propagate SQL, paths, ciphertexts or provider errors.
}
