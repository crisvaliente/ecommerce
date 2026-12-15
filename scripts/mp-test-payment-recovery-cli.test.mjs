import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { HELP } from './lib/mp-test-payment-recovery.mjs';
const cli=new URL('./mp-test-payment-recovery.mjs',import.meta.url);
function run(args) {
  return spawnSync(process.execPath,['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON','--experimental-strip-types','--',cli.pathname,...args],{
    encoding:'utf8',timeout:5000,env:{PATH:process.env.PATH},
  });
}
test('public child CLI help exact stdout/stderr/status, without secrets/DB/environment discovery',()=>{
  const r=run(['--help']);assert.equal(r.status,0);assert.equal(r.stdout,HELP);assert.equal(r.stderr,'');
});
for(const args of [[],['apply'],['--unknown','PRIVATE'],['--help','--apply'],['--token','PRIVATE'],['--access-token=PRIVATE'],
  ['--private-key','PRIVATE'],['--password','PRIVATE'],['--env-file','PRIVATE'],['--approved-at','2020-01-01T00:00:00Z'],
  ['--mode','live'],['--empresa','invalid'],['--apply']]) {
  test('public child CLI rejects '+(args[0]??'empty')+' with fixed nonsecret output',()=>{
    const r=run(args);assert.equal(r.status,2);assert.equal(r.stdout,'');assert.equal(r.stderr,'invalid_arguments\n');
  });
}
