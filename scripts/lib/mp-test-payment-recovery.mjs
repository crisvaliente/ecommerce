import { openCredential } from '../../src/lib/mercadoPagoCredentials.ts';
import { verifyMercadoPagoTestIdentity } from '../../src/lib/mercadoPagoAccountIdentity.ts';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const paymentId = /^[1-9][0-9]{0,24}$/;
const fingerprint = /^[a-f0-9]{32}(?::[a-f0-9]{32}){3}$/;
export const HELP = `Local TEST payment reconciliation (inspection by default).
Usage: node --experimental-strip-types -- scripts/mp-test-payment-recovery.mjs [--apply --expect FINGERPRINT] --empresa UUID --pedido UUID --intento UUID --payment ID --receipt UUID
Requires ALLOW_LOCAL_SUPABASE_MUTATIONS=1 for guarded local SQL and the existing MP_CREDENTIALS_PRIVATE_KEY_V<n> environment convention.
No secret/key/token flags, environment files, production, new payments or receipt replay.
Real application requires separate human authorization. Unknown outcome: inspect; do not retry.
`;
export class RecoveryError extends Error {
  constructor(code, status = 1) { super(code); this.code = code; this.status = status; }
}
const refuse = (code = 'recovery_refused') => { throw new RecoveryError(code); };
export function parseArgs(args) {
  if (args.length === 1 && args[0] === '--help') return { help: true };
  const names = { '--empresa':'empresa', '--pedido':'pedido', '--intento':'intento', '--payment':'payment', '--receipt':'receipt', '--expect':'expect' };
  const result = { apply: false };
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--apply' && !result.apply) { result.apply = true; continue; }
    const key = names[flag];
    if (!key || result[key] !== undefined || !args[i+1] || args[i+1].startsWith('--')) throw new RecoveryError('invalid_arguments',2);
    result[key] = args[++i];
  }
  if (!['empresa','pedido','intento','receipt'].every(k => uuid.test(result[k] ?? '')) || !paymentId.test(result.payment ?? '') ||
      (result.apply && !fingerprint.test(result.expect ?? '')) || (!result.apply && result.expect !== undefined)) throw new RecoveryError('invalid_arguments',2);
  return result;
}
export const literal = (value) => `'${String(value).replaceAll("'", "''")}'`;
const hash = (alias) => `md5((to_jsonb(${alias}) || jsonb_build_object('_xmin', ${alias}.xmin::text))::text)`;
export function snapshotSql(t) {
  return `\\set QUIET 1\nbegin read only; set local statement_timeout='5s';
select jsonb_build_object('credential',to_jsonb(c),'receipt',to_jsonb(r),'attempt',to_jsonb(i),'order',to_jsonb(p),
'fingerprint',concat_ws(':',${hash('c')},${hash('r')},${hash('i')},${hash('p')}))
from public.empresa_mercadopago c join public.intento_pago i on i.empresa_id=c.empresa_id
join public.pedido p on p.id=i.pedido_id and p.empresa_id=c.empresa_id
join public.webhook_recepcion_mp r on r.empresa_id=c.empresa_id
where c.empresa_id=${literal(t.empresa)}::uuid and i.id=${literal(t.intento)}::uuid
and p.id=${literal(t.pedido)}::uuid and r.id=${literal(t.receipt)}::uuid; commit;`;
}

// Compare integer microseconds, never millisecond-rounded Date boundaries.
export function instant(value) {
  const m = typeof value === 'string' && /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!m) refuse();
  const [y,mo,d,h,mi,s] = m.slice(1,7).map(Number);
  if (y < 1970 || mo < 1 || mo > 12 || d < 1 || h > 23 || mi > 59 || s > 59) refuse();
  const ms = Date.UTC(y,mo-1,d,h,mi,s);
  const date = new Date(ms);
  if (date.getUTCMonth() !== mo-1 || date.getUTCDate() !== d) refuse();
  let offset = 0;
  if (m[8] !== 'Z') {
    const oh = Number(m[8].slice(1,3)), om = Number(m[8].slice(4));
    if (oh > 14 || om > 59 || (oh === 14 && om !== 0)) refuse();
    offset = (oh*60+om)*60*(m[8][0] === '+' ? 1 : -1);
  }
  return BigInt(ms)*1000n + BigInt((m[7] ?? '').padEnd(6,'0')) - BigInt(offset)*1000000n;
}
function cents(value) {
  if (!/^(?:0|[1-9]\d{0,7})(?:\.\d{1,2})?$/.test(String(value))) refuse();
  const [whole,fraction=''] = String(value).split('.');
  return BigInt(whole)*100n + BigInt(fraction.padEnd(2,'0'));
}
export function verifyPayment(target, snapshot, payment) {
  const { credential, receipt, attempt, order } = snapshot;
  if (!credential || !receipt || !attempt || !order || !payment) refuse();

  if (!fingerprint.test(snapshot.fingerprint ?? '') ||
      credential.empresa_id !== target.empresa || credential.live_mode !== false || credential.estado !== 'activo' ||
      !Number.isSafeInteger(credential.mp_user_id) || credential.mp_user_id <= 0 ||
      !Number.isSafeInteger(credential.key_version) || credential.key_version < 1) refuse();

  if (attempt.id !== target.intento || attempt.empresa_id !== target.empresa || attempt.pedido_id !== target.pedido ||
      attempt.mp_user_id !== credential.mp_user_id || attempt.canal_pago !== 'mercadopago' ||
      order.id !== target.pedido || order.empresa_id !== target.empresa ||
      receipt.id !== target.receipt || receipt.empresa_id !== target.empresa || receipt.payment_id !== target.payment ||
      receipt.verification_mode !== 'signature' || receipt.estado !== 'absorbido' || receipt.detalle !== 'cuenta_no_coincide') refuse();

  if ((typeof payment.id === 'number' && !Number.isSafeInteger(payment.id)) || String(payment.id) !== target.payment ||
      payment.status !== 'approved' || typeof payment.live_mode !== 'boolean' ||
      String(payment.collector_id) !== String(credential.mp_user_id) || payment.external_reference !== target.intento ||
      payment.currency_id !== 'UYU' || typeof payment.transaction_amount !== 'number' ||
      typeof payment.transaction_amount_refunded !== 'number' ||
      cents(payment.transaction_amount) !== cents(order.total) || cents(order.total) <= 0n ||
      cents(payment.transaction_amount_refunded) !== 0n) refuse();

  const approved = instant(payment.date_approved);
  if (approved < instant(order.creado_en) || approved > instant(order.expira_en)) refuse();
  const pending = order.estado === 'pendiente_pago' && order.intento_pago_consolidado_id === null &&
    attempt.estado === 'iniciado' && (attempt.external_id === null || attempt.external_id === target.payment);
  const paid = order.estado === 'pagado' && order.intento_pago_consolidado_id === target.intento &&
    attempt.estado === 'aprobado' && attempt.external_id === target.payment;
  if (!pending && !paid) refuse();
  return {
    approved: payment.date_approved,
    amount: String(payment.transaction_amount),
    seller: String(credential.mp_user_id),
    mode: payment.live_mode,
  };
}
export function applySql(t, verified) {
  return `\\set QUIET 1\nbegin; set local lock_timeout='5s'; set local statement_timeout='15s';
select public.reconciliar_pago_test_local(${[t.empresa,t.pedido,t.intento,t.receipt,t.payment,t.expect,verified.seller,verified.amount,'UYU',verified.approved,verified.mode].map(literal).join(',')}); commit;`;
}
async function getPayment(fetchImpl, token, id, timeoutMs) {
  const controller = new AbortController();
  let timer;
  try {
    return await Promise.race([
      (async () => {
        const response=await fetchImpl(`https://api.mercadopago.com/v1/payments/${id}`,{
          method:'GET',headers:{Authorization:`Bearer ${token}`},redirect:'error',signal:controller.signal,
        });
        if (!response.ok) refuse();
        return await response.json();
      })(),
      new Promise((_, reject) => { timer=setTimeout(() => { controller.abort(); reject(new RecoveryError('provider_unavailable')); },timeoutMs); }),
    ]);
  } catch { refuse('provider_unavailable'); }
  finally { clearTimeout(timer); controller.abort(); }
}
// Inject every IO boundary. No provider calls, keys or DB discovery at import time.
export async function recover({target,runSql,env,fetchImpl=fetch,verifyIdentity=verifyMercadoPagoTestIdentity,timeoutMs=3000}) {
  const read = await runSql(snapshotSql(target));
  if (read.code!==0) refuse('inspection_failed');
  let snapshot;
  try { snapshot=JSON.parse(read.stdout); } catch { refuse('inspection_failed'); }
  // Validate identity/context before decryption or upstream access.
  const c=snapshot?.credential;
  if (!c || c.empresa_id!==target.empresa || c.estado!=='activo' || c.live_mode!==false ||
      !Number.isSafeInteger(c.mp_user_id) || c.mp_user_id<=0 || !Number.isSafeInteger(c.key_version) || c.key_version<1) refuse();
  if (target.apply && target.expect!==snapshot.fingerprint) {
    // Original approved proof permits concurrent/repeated same-payment invocation;
    // the locked SQL function alone decides whether this is that exact no-op.
    if (snapshot.order?.estado!=='pagado') refuse('state_changed');
  }
  let token;
  try { token=openCredential({privateKeyPem:env[`MP_CREDENTIALS_PRIVATE_KEY_V${c.key_version}`],sealed:c.access_token_enc,empresaId:target.empresa,field:'access_token',keyVersion:c.key_version}); }
  catch { refuse('credentials_unavailable'); }
  if (await verifyIdentity(token,c.mp_user_id)!=='verified') refuse('test_identity_required');
  const payment=await getPayment(fetchImpl,token,target.payment,timeoutMs);
  const verified=verifyPayment(target,snapshot,payment);
  if (!target.apply) return `inspection_verified\nfingerprint: ${snapshot.fingerprint}\nNo changes applied. Separate human authorization required.\n`;
  let result;
  try { result=await runSql(applySql(target,verified)); }
  catch { refuse('outcome_unknown_inspect_do_not_retry'); }
  if (result.code!==0 || !['reconciled','already_reconciled'].includes(result.stdout?.trim())) refuse('outcome_unknown_inspect_do_not_retry');
  return `${result.stdout.trim()}\n`;
}
