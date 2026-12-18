import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateCredentialKeyPair, sealCredential } from '../src/lib/mercadoPagoCredentials.ts';
import { recover, instant, parseArgs, verifyPayment, snapshotSql, applySql } from './lib/mp-test-payment-recovery.mjs';

const target={empresa:'10000000-0000-4000-8000-000000000001',pedido:'30000000-0000-4000-8000-000000000001',
  intento:'40000000-0000-4000-8000-000000000001',receipt:'50000000-0000-4000-8000-000000000001',payment:'12345',apply:false};
const keys=generateCredentialKeyPair();
const sealed=sealCredential({publicKeyPem:keys.publicKeyPem,plaintext:'fake-token',empresaId:target.empresa,field:'access_token',keyVersion:1});
const fingerprint=Array(4).fill('a'.repeat(32)).join(':');
const snapshot={fingerprint,credential:{empresa_id:target.empresa,live_mode:false,estado:'activo',mp_user_id:42,key_version:1,access_token_enc:sealed},
  receipt:{id:target.receipt,empresa_id:target.empresa,payment_id:target.payment,verification_mode:'signature',estado:'absorbido',detalle:'cuenta_no_coincide'},
  attempt:{id:target.intento,empresa_id:target.empresa,pedido_id:target.pedido,mp_user_id:42,canal_pago:'mercadopago',estado:'iniciado',external_id:null},
  order:{id:target.pedido,empresa_id:target.empresa,total:34,creado_en:'2020-01-01T00:00:00.000001Z',expira_en:'2020-01-01T01:00:00.011360Z',estado:'pendiente_pago',intento_pago_consolidado_id:null}};
const payment={id:12345,status:'approved',collector_id:42,external_reference:target.intento,currency_id:'UYU',transaction_amount:34,
  transaction_amount_refunded:0,date_approved:'2020-01-01T00:30:00Z',live_mode:true};
function io(extra={}) {
  const queries=[],requests=[];
  return {queries,requests,options:{target,env:{MP_CREDENTIALS_PRIVATE_KEY_V1:keys.privateKeyPem},
    runSql:async query=>{queries.push(query);return {code:0,stdout:queries.length===1?JSON.stringify(snapshot):'reconciled'};},
    verifyIdentity:async(token,id)=>{assert.equal(token,'fake-token');assert.equal(id,42);return 'verified';},
    fetchImpl:async(url,options)=>{requests.push({url,options});return {ok:true,json:async()=>payment};},...extra}};
}
test('default inspection is read-only, decrypts bound credential, GET only, no payload or routes in result',async()=>{
  const f=io();const output=await recover(f.options);
  assert.equal(output,`inspection_verified\nfingerprint: ${fingerprint}\nNo changes applied. Separate human authorization required.\n`);
  assert.equal(f.queries.length,1);assert.match(f.queries[0],/begin read only/);
  assert.equal(f.requests.length,1);assert.equal(f.requests[0].options.method,'GET');assert.equal(f.requests[0].options.redirect,'error');
  assert.equal(f.requests[0].options.headers.Authorization,'Bearer fake-token');assert.equal(f.requests[0].options.signal.aborted,true);
});
test('explicit apply uses verified provider date and safe compact SQL, not an operator date',async()=>{
  const f=io({target:{...target,apply:true,expect:fingerprint}});
  assert.equal(await recover(f.options),'reconciled\n');assert.equal(f.queries.length,2);
  assert.match(f.queries[1],/reconciliar_pago_test_local/);assert.match(f.queries[1],/2020-01-01T00:30:00Z/);
  assert.doesNotMatch(f.queries[1],/fake-token|v1:|raw|collector_id|webhook/);
});
test('real authenticated TEST helper is reused with bounded GET and exact seller/site/tags',async()=>{
  const original=globalThis.fetch;
  try {
    for(const identity of [
      {id:42,site_id:'MLU',tags:['test_user']},
      {id:43,site_id:'MLU',tags:['test_user']},
      {id:42,site_id:'MLA',tags:['test_user']},
      {id:42,site_id:'MLU',tags:[]},
    ]) {
      let identityCalls=0;
      globalThis.fetch=async(url,options)=>{
        identityCalls++;
        assert.equal(url,'https://api.mercadopago.com/users/me');
        assert.equal(options.method,'GET');
        assert.equal(options.redirect,'error');
        assert.equal(options.headers.Authorization,'Bearer fake-token');
        return {ok:true,json:async()=>identity};
      };
      const f=io({verifyIdentity:undefined});
      if(identity.id===42 && identity.site_id==='MLU' && identity.tags.includes('test_user')) {
        await recover(f.options);
        assert.equal(f.requests.length,1);
      } else {
        await assert.rejects(recover(f.options),{code:'test_identity_required'});
        assert.equal(f.requests.length,0);
      }
      assert.equal(identityCalls,1);
      assert.equal(f.queries.length,1);
    }
  } finally { globalThis.fetch=original; }
});
for(const result of ['rejected','unavailable']) test('TEST identity '+result+' prevents payment lookup/writes',async()=>{
  const f=io({verifyIdentity:async()=>result});await assert.rejects(recover(f.options),{code:'test_identity_required'});
  assert.equal(f.requests.length,0);assert.equal(f.queries.length,1);
});
for(const [name,update] of [
  ['signature',s=>s.receipt.verification_mode='bypass'],['receipt tenant',s=>s.receipt.empresa_id=target.pedido],
  ['attempt tenant',s=>s.attempt.empresa_id=target.pedido],['order tenant',s=>s.order.empresa_id=target.pedido],
  ['attempt seller',s=>s.attempt.mp_user_id=43],['credential live',s=>s.credential.live_mode=true],
  ['inactive',s=>s.credential.estado='inactivo'],['receipt status',s=>s.receipt.estado='error'],
  ['channel',s=>s.attempt.canal_pago='efectivo'],['order state',s=>s.order.estado='cancelado'],
]) test(name+' snapshot mismatch refuses',()=>{
  const s=structuredClone(snapshot);update(s);assert.throws(()=>verifyPayment(target,s,payment));
});
for(const [name,patch] of [
  ['missing approval',{date_approved:null}],['no timezone',{date_approved:'2020-01-01T00:30:00'}],
  ['after expiry microsecond',{date_approved:'2020-01-01T01:00:00.011361Z'}],
  ['before creation microsecond',{date_approved:'2020-01-01T00:00:00Z'}],
  ['wrong currency',{currency_id:'USD'}],['refund',{transaction_amount_refunded:0.01}],
  ['missing refund',{transaction_amount_refunded:undefined}],['negative refund',{transaction_amount_refunded:-1}],
  ['wrong amount',{transaction_amount:34.01}],['string amount',{transaction_amount:'34'}],
  ['unsafe payment id',{id:9007199254740992}],['collector',{collector_id:43}],['reference',{external_reference:target.pedido}],
  ['mode absent',{live_mode:undefined}],['mode string',{live_mode:'true'}],['status',{status:'pending'}],
]) test(name+' payment refuses',()=>assert.throws(()=>verifyPayment(target,snapshot,{...payment,...patch})));
for(const value of [undefined,'','infinity','2020-02-30T00:30:00Z','2020-01-01T24:00:00Z','2020-01-01T00:00:60Z',
  '2020-01-01T00:00:00.0000001Z','2020-01-01T00:00:00+15:00','2020-01-01T00:00:00+14:01']) {
  test('invalid timestamp '+value,()=>assert.throws(()=>instant(value)));
}
test('microseconds/timezones retained and inclusive original bounds',()=>{
  assert.equal(instant('2019-12-31T22:00:00.011360-03:00'),instant(snapshot.order.expira_en));
  assert.equal(instant('2020-01-01T01:00:00.011361Z')-instant(snapshot.order.expira_en),1n);
  for(const date_approved of [snapshot.order.creado_en,snapshot.order.expira_en]) assert.doesNotThrow(()=>verifyPayment(target,snapshot,{...payment,date_approved}));
});
for(const phase of ['headers','body']) test('bounded complete payment '+phase+' deadline, even uncooperative transport',async()=>{
  let signal;
  const f=io({timeoutMs:15,fetchImpl:async(_url,options)=>{signal=options.signal;
    if(phase==='headers')return new Promise(()=>{});return {ok:true,json:()=>new Promise(()=>{})};}});
  await assert.rejects(recover(f.options),{code:'provider_unavailable'});assert.equal(signal.aborted,true);assert.equal(f.queries.length,1);
});
for(const failure of ['transport','http','json']) test('provider '+failure+' safely refuses',async()=>{
  const f=io({fetchImpl:async()=>{if(failure==='transport')throw new Error('PRIVATE');return {ok:failure!=='http',json:async()=>{throw new Error('PRIVATE');}};}});
  await assert.rejects(recover(f.options),{code:'provider_unavailable'});assert.equal(f.queries.length,1);
});
for(const failure of ['throw','nonzero','malformed','no-result']) test('apply '+failure+' is UNKNOWN; never auto-retries',async()=>{
  let calls=0;
  const f=io({target:{...target,apply:true,expect:fingerprint},runSql:async()=>{
    if(++calls===1)return {code:0,stdout:JSON.stringify(snapshot)};
    if(failure==='throw')throw new Error('PRIVATE');
    return {code:failure==='nonzero'?1:0,stdout:failure==='malformed'?'PRIVATE':'',stderr:'PRIVATE'};
  }});
  await assert.rejects(recover(f.options),{code:'outcome_unknown_inspect_do_not_retry'});assert.equal(calls,2);
});
test('changed expected pending state stops before provider',async()=>{
  const f=io({target:{...target,apply:true,expect:Array(4).fill('b'.repeat(32)).join(':')}});
  await assert.rejects(recover(f.options),{code:'state_changed'});assert.equal(f.requests.length,0);
});
test('wrong key or ciphertext context refuses before provider',async()=>{
  const f=io({env:{MP_CREDENTIALS_PRIVATE_KEY_V1:generateCredentialKeyPair().privateKeyPem}});
  await assert.rejects(recover(f.options),{code:'credentials_unavailable'});assert.equal(f.requests.length,0);
});
test('SQL builders quote values; CLI never accepts an approval date or environment override',()=>{
  const args=['--empresa',target.empresa,'--pedido',target.pedido,'--intento',target.intento,'--receipt',target.receipt,'--payment',target.payment];
  assert.equal(parseArgs(args).apply,false);
  for(const flag of ['--approved-at','--mode','--target','--token','--private-key','--env-file','--access-token']) assert.throws(()=>parseArgs([...args,flag,'PRIVATE']),{code:'invalid_arguments'});
  assert.throws(()=>parseArgs([...args,'--apply']),{code:'invalid_arguments'});
  assert.doesNotThrow(()=>parseArgs([...args,'--apply','--expect',fingerprint]));
  assert.match(snapshotSql(target),/xmin/);assert.match(applySql({...target,expect:fingerprint},{seller:42,amount:34,approved:"bad'quote",mode:true}),/bad''quote/);
});
