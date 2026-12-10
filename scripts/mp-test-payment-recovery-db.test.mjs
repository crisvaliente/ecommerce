import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync, execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { generateCredentialKeyPair, sealCredential } from '../src/lib/mercadoPagoCredentials.ts';
import { recover, snapshotSql, applySql, literal } from './lib/mp-test-payment-recovery.mjs';

const enabled = process.env.MP_TEST_RECOVERY_DISPOSABLE === '1';
const image = 'public.ecr.aws/supabase/postgres:15.8.1.085@sha256:af083ef64d0408c8f098ee6f5c364a59b26f36fbc0f3a334a62c5c1d57362e9b';
const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const env = { PATH: process.env.PATH, DOCKER_HOST: 'unix:///var/run/docker.sock' };
const docker = (...args) => execFileSync('docker', ['--host','unix:///var/run/docker.sock', ...args], {encoding:'utf8',timeout:30000,env});
const target = { empresa:'10000000-0000-4000-8000-000000000001',pedido:'30000000-0000-4000-8000-000000000001',
  intento:'40000000-0000-4000-8000-000000000001',receipt:'50000000-0000-4000-8000-000000000001',payment:'12345',apply:true };
const payment = { id:12345,status:'approved',collector_id:42,external_reference:target.intento,currency_id:'UYU',
  transaction_amount:34,transaction_amount_refunded:0,date_approved:'2020-01-01T01:00:00.011360Z',live_mode:true };
const key=generateCredentialKeyPair();
const sealed=sealCredential({publicKeyPem:key.publicKeyPem,plaintext:'fake-token',empresaId:target.empresa,field:'access_token',keyVersion:1});
const verified={seller:'42',amount:'34',approved:payment.date_approved,mode:true};
const stateSql=`select jsonb_build_object(
'orders',(select jsonb_agg(to_jsonb(x) order by id) from pedido x),
'attempts',(select jsonb_agg(to_jsonb(x) order by id) from intento_pago x),
'products',(select jsonb_agg(to_jsonb(x) order by id) from producto x),
'variants',(select jsonb_agg(to_jsonb(x) order by id) from producto_variante x),
'receipts',(select jsonb_agg(to_jsonb(x) order by id) from webhook_recepcion_mp x),
'credentials',(select jsonb_agg(to_jsonb(x) order by empresa_id) from empresa_mercadopago x),
'proofs',(select jsonb_agg(to_jsonb(x) order by intento_id) from mp_test_recovery_proof x));`;

test('disposable PostgreSQL: recovery, refusal atomicity, role boundary and concurrency', {skip: !enabled}, async t => {
  const name = 'mp-test-recovery-' + randomUUID();
  const id = docker('run','--rm','-d','--name',name,'--network','none','--pull','never',
    '--tmpfs','/var/lib/postgresql/data:rw,mode=1777','--user','postgres','--entrypoint','sh',image,
    '-c','initdb -D /var/lib/postgresql/data/db --auth=trust >/dev/null && exec postgres -D /var/lib/postgresql/data/db -c listen_addresses= -c unix_socket_directories=/var/run/postgresql').trim();
  const args = (db) => ['--host','unix:///var/run/docker.sock','exec','-i',id,'psql','-X','-q','-U','postgres','-d',db,'-At','-v','ON_ERROR_STOP=1'];
  const run = (db,input) => {
    try { return {code:0,stdout:execFileSync('docker',args(db),{input,encoding:'utf8',timeout:30000,env,stdio:['pipe','pipe','pipe']}),stderr:''}; }
    catch(e) { return {code:1,stdout:e.stdout,stderr:e.stderr}; }
  };
  const sql = (db,input) => { const result=run(db,input); assert.equal(result.code,0,result.stderr); return result.stdout.trim(); };
  const asyncSql = (db,input) => new Promise(resolve => {
    const child=execFile('docker',args(db),{encoding:'utf8',timeout:30000,env},(e,stdout,stderr)=>resolve({code:e?1:0,stdout,stderr}));
    child.stdin.on('error',()=>{}); child.stdin.end(input);
  });
  let sequence=0;
  const fixture = () => {
    const db='case_'+(++sequence);
    sql('postgres',`create database ${db} template recovery_template;`);
    const current=JSON.parse(sql(db,snapshotSql(target)));
    const bound={...target,expect:current.fingerprint};
    const invoke=(options={})=>recover({target:bound,env:{MP_CREDENTIALS_PRIVATE_KEY_V1:key.privateKeyPem},
      runSql:async query=>run(db,query),verifyIdentity:async(token,seller)=>{assert.equal(token,'fake-token');assert.equal(seller,42);return 'verified';},
      fetchImpl:async(url,request)=>{assert.equal(url,'https://api.mercadopago.com/v1/payments/12345');assert.equal(request.method,'GET');assert.equal(request.redirect,'error');return {ok:true,json:async()=>payment};},...options});
    return {db,bound,invoke,before:()=>sql(db,stateSql)};
  };
  try {
    docker('exec', id, 'sh','-c', 'for i in $(seq 1 100); do pg_isready -U postgres >/dev/null 2>&1 && exit 0; sleep 0.1; done; exit 1');
    sql('postgres','create database recovery_template;');
    sql('recovery_template',read('scripts/fixtures/mp-test-payment-recovery.sql'));
    for(const path of ['20260416190000_mp_webhook_receipt_hardening.sql','20261103120000_mercadopago_per_store_credentials.sql',
      '20261110120000_mp_webhook_receipt_store_isolation.sql','20260410120000_mp_phase1_fix_consolidation_semantics.sql',
      '20260731160000_restrict_payment_rpc_execute.sql','20261210040000_mp_test_late_reconciliation.sql']) {
      if(path==='20261210040000_mp_test_late_reconciliation.sql') {
        sql('recovery_template',`alter default privileges for role postgres in schema public grant all on tables to anon, authenticated, service_role;
          alter default privileges for role postgres in schema public grant execute on functions to anon, authenticated, service_role;`);
      }
      sql('recovery_template',read('supabase/migrations/'+path));
    }
    const attemptMigration=read('supabase/migrations/20260306104035_b3_create_intento_pago.sql');
    sql('recovery_template',attemptMigration.slice(attemptMigration.indexOf('create or replace function public.intento_pago_assert_empresa_match'),attemptMigration.indexOf('-- 11. RLS')));
    sql('recovery_template',`insert into empresa_mercadopago(empresa_id,mp_user_id,live_mode,webhook_key,access_token_enc,webhook_secret_enc,key_version)
      values (${literal(target.empresa)},42,false,${literal('a'.repeat(43))},${literal(sealed)},'v1:fake',1);
      update intento_pago set mp_user_id=42;
      insert into webhook_recepcion_mp(id,empresa_id,x_request_id,payment_id,signature_ts,trace_id,verification_mode,estado,detalle)
      values (${literal(target.receipt)},${literal(target.empresa)},'fake-request','12345',1,'fake-trace','signature','absorbido','cuenta_no_coincide');`);

    await t.test('verified in-window payment recovers expired order once; immutable dates/receipt/other tenant',async()=>{
      const f=fixture(), before=JSON.parse(f.before());
      assert.equal(await f.invoke(),'reconciled\n');
      const after=JSON.parse(f.before());
      assert.equal(after.products[0].stock,33); assert.equal(after.products[1].stock,34);
      assert.equal(after.orders[0].estado,'pagado');assert.equal(after.attempts[0].estado,'aprobado');
      assert.equal(after.proofs.length,1);assert.equal(after.proofs[0].operator_role,'postgres');
      assert.equal(after.orders[0].creado_en,before.orders[0].creado_en);assert.equal(after.orders[0].expira_en,before.orders[0].expira_en);
      assert.deepEqual(after.receipts,before.receipts);assert.deepEqual(after.credentials,before.credentials);
      assert.equal(await f.invoke(),'already_reconciled\n'); assert.deepEqual(JSON.parse(f.before()),after);
    });
    for(const [name,patch] of [
      ['microsecond after expiry',{date_approved:'2020-01-01T01:00:00.011361Z'}],
      ['microsecond before creation',{date_approved:'2020-01-01T00:00:00.000000Z'}],
      ['missing approval',{date_approved:undefined}],['naive approval',{date_approved:'2020-01-01T00:30:00'}],
      ['invalid calendar',{date_approved:'2020-02-30T00:00:00Z'}],['refund',{transaction_amount_refunded:0.01}],
      ['money',{transaction_amount:33}],['seller',{collector_id:43}],['reference',{external_reference:target.pedido}],
      ['currency',{currency_id:'USD'}],['mode',{live_mode:'true'}],['status',{status:'pending'}],['payment id',{id:12346}],
    ]) await t.test(name+' refuses without writes',async()=>{
      const f=fixture(),before=f.before();
      await assert.rejects(f.invoke({fetchImpl:async()=>({ok:true,json:async()=>({...payment,...patch})})}));
      assert.equal(f.before(),before);
    });
    for(const date of ['2020-01-01T00:00:00.000001Z','2019-12-31T22:00:00.011360-03:00']) {
      await t.test('inclusive/timezone boundary '+date,async()=>{
        const f=fixture();assert.equal(await f.invoke({fetchImpl:async()=>({ok:true,json:async()=>({...payment,date_approved:date})})}),'reconciled\n');
      });
    }
    for(const [name,change] of [
      ['stock unavailable','update producto set stock=0 where id=\'20000000-0000-4000-8000-000000000001\''],
      ['receipt tenant',`update webhook_recepcion_mp set empresa_id='10000000-0000-4000-8000-000000000002'`],
      ['receipt terminal state',"update webhook_recepcion_mp set estado='procesado'"],
      ['receipt wrong payment',"update webhook_recepcion_mp set payment_id='999'"],
      ['receipt reason',"update webhook_recepcion_mp set detalle='other'"],
      ['config version',"update empresa_mercadopago set key_version=2"],
      ['config ciphertext',"update empresa_mercadopago set access_token_enc='v1:changed'"],
      ['config seller',"update empresa_mercadopago set mp_user_id=43"],
      ['config mode',"update empresa_mercadopago set live_mode=true"],
      ['attempt state',"update intento_pago set estado='cancelado'"],
      ['order state',"update pedido set estado='cancelado'"],
      ['order amount',"update pedido set total=35"],
    ]) await t.test(name+' changed during lookup: full refusal/rollback',async()=>{
      const f=fixture(); let changed;
      await assert.rejects(f.invoke({fetchImpl:async()=>{
        sql(f.db,change); changed=f.before(); return {ok:true,json:async()=>payment};
      }}));
      assert.equal(f.before(),changed);
      assert.equal(sql(f.db,'select count(*) from mp_test_recovery_proof'),'0');
    });
    await t.test('existing payment claimed by another tenant fails unique index and rolls back entire recovery',async()=>{
      const f=fixture();
      sql(f.db,`insert into pedido(id,empresa_id,total,creado_en,expira_en) values
        ('30000000-0000-4000-8000-000000000004','10000000-0000-4000-8000-000000000002',34,now(),now()+interval '1 hour');
        insert into intento_pago(id,pedido_id,empresa_id,external_id) values
        ('40000000-0000-4000-8000-000000000004','30000000-0000-4000-8000-000000000004','10000000-0000-4000-8000-000000000002','12345');`);
      const before=f.before();
      await assert.rejects(f.invoke());
      assert.equal(f.before(),before);
    });
    await t.test('DB independently enforces exact approval bounds and snapshot',()=>{
      for(const approved of ['2020-01-01T01:00:00.011361Z','2020-01-01T00:00:00Z','2020-01-01T00:30:00','invalid']) {
        const f=fixture(),before=f.before();
        assert.equal(run(f.db,applySql(f.bound,{...verified,approved})).code,1); assert.equal(f.before(),before);
      }
      const f=fixture(),before=f.before();
      assert.equal(run(f.db,applySql({...f.bound,expect:'0'.repeat(32)+':'+f.bound.expect.split(':').slice(1).join(':')},verified)).code,1);
      assert.equal(f.before(),before);
    });
    await t.test('normal service RPC expired path stays unchanged without protected proof',()=>{
      const f=fixture();
      assert.equal(sql(f.db,`set role service_role; select ok||'|'||consolidacion_codigo from procesar_notificacion_intento_pago('${target.intento}','aprobado')`),'false|pedido_expirado');
      assert.equal(sql(f.db,'select count(*) from mp_test_recovery_proof'),'0');
    });
    await t.test('app roles cannot invoke recovery or plant/change proof/date',()=>{
      for(const role of ['anon','authenticated','service_role']) {
        const f=fixture(),before=f.before();
        for(const query of [applySql(f.bound,verified).replace('begin;',`begin; set local role ${role};`),
          `set role ${role}; insert into mp_test_recovery_proof(intento_id,approved_at) values ('${target.intento}','2020-01-01T00:30:00Z')`,
          `set role ${role}; update mp_test_recovery_proof set approved_at='2020-01-01T00:30:00Z'`,
          `set role ${role}; delete from mp_test_recovery_proof`,
        ]) { const result=run(f.db,query);assert.equal(result.code,1);assert.match(result.stderr,/permission denied/);assert.equal(f.before(),before); }
      }
    });
    await t.test('signature constraint and wrong/stale proof bindings never mutate data',async()=>{
      const f=fixture();
      const initial=f.before();
      assert.equal(run(f.db,"update webhook_recepcion_mp set verification_mode='bypass'").code,1);
      assert.equal(f.before(),initial);
      await f.invoke();
      const paid=f.before();
      for(const wrong of [
        {...verified,approved:'2020-01-01T00:30:00Z'},
        {...verified,mode:false},
        {...verified,seller:'43'},
        {...verified,amount:'33'},
      ]) {
        assert.equal(run(f.db,applySql(f.bound,wrong)).code,1);
        assert.equal(f.before(),paid);
      }
      const fresh=JSON.parse(sql(f.db,snapshotSql(target))).fingerprint;
      assert.equal(run(f.db,applySql({...f.bound,expect:fresh},verified)).code,1);
      assert.equal(f.before(),paid);
    });
    await t.test('proof append-only and stale config after success refuses repeat',async()=>{
      const f=fixture();await f.invoke();const before=f.before();
      assert.equal(run(f.db,"update mp_test_recovery_proof set amount=1").code,1);assert.equal(f.before(),before);
      sql(f.db,"update empresa_mercadopago set webhook_key=repeat('b',43)"); const changed=f.before();
      await assert.rejects(f.invoke());assert.equal(f.before(),changed);
    });
    await t.test('concurrent duplicate SQL calls decrement only once',async()=>{
      const f=fixture();const results=await Promise.all([asyncSql(f.db,applySql(f.bound,verified)),asyncSql(f.db,applySql(f.bound,verified))]);
      assert.deepEqual(results.map(r=>{assert.equal(r.code,0,r.stderr);return r.stdout.trim();}).sort(),['already_reconciled','reconciled']);
      assert.equal(sql(f.db,'select sum(stock) from producto'),'67');assert.equal(sql(f.db,'select count(*) from mp_test_recovery_proof'),'1');
    });
    await t.test('competing stock claim leaves recovery entirely rolled back',async()=>{
      const f=fixture();
      // Competing normal order has its own attempt and shares the sole available unit.
      sql(f.db,`update producto set stock=1 where id='20000000-0000-4000-8000-000000000001';
        insert into pedido(id,empresa_id,total,creado_en,expira_en) values ('30000000-0000-4000-8000-000000000003','${target.empresa}',34,now(),now()+interval '1 hour');
        insert into intento_pago(id,pedido_id,empresa_id) values ('40000000-0000-4000-8000-000000000003','30000000-0000-4000-8000-000000000003','${target.empresa}');
        insert into pedido_item(pedido_id,empresa_id,producto_id,cantidad) values ('30000000-0000-4000-8000-000000000003','${target.empresa}','20000000-0000-4000-8000-000000000001',1);`);
      const competing=asyncSql(f.db,`begin; select 1 from producto where id='20000000-0000-4000-8000-000000000001' for update; select pg_sleep(0.3); select ok from procesar_notificacion_intento_pago('40000000-0000-4000-8000-000000000003','aprobado'); commit;`);
      // Wait for actual competing lock, not a scheduling guess.
      let locked=false;
      for(let n=0;n<30;n++) {
        const observed=await asyncSql(f.db,"select count(*) from pg_stat_activity where datname=current_database() and wait_event='PgSleep' and pid<>pg_backend_pid()");
        assert.equal(observed.code,0,observed.stderr);
        if(observed.stdout.trim()!=='0'){locked=true;break;}
      }
      assert.equal(locked,true);
      const recovery=await asyncSql(f.db,applySql(f.bound,verified));const claim=await competing;
      assert.equal(claim.code,0,claim.stderr);assert.equal(recovery.code,1);
      assert.equal(sql(f.db,`select estado||'|'||coalesce(external_id,'NULL') from intento_pago where id='${target.intento}'`),'iniciado|NULL');
      assert.equal(sql(f.db,`select estado from pedido where id='${target.pedido}'`),'pendiente_pago');
      assert.equal(sql(f.db,'select count(*) from mp_test_recovery_proof'),'0');
      assert.equal(sql(f.db,"select stock from producto where id='20000000-0000-4000-8000-000000000001'"),'0');
    });
  } finally { docker('stop','--time','1',id); }
});
