import { mkdtemp, writeFile, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLocalSql } from './lib/mp-credentials-sql.mjs';
import { HELP, RecoveryError, parseArgs, recover } from './lib/mp-test-payment-recovery.mjs';

async function runSql(sql) {
  // SQL can contain sealed credentials only in memory, never in argv/logs.
  // Dedicated owner-only temporary file required by the existing guarded runner.
  const dir = await mkdtemp(join(tmpdir(),'mp-test-recovery-'));
  const path = join(dir,'query.sql');
  try {
    await writeFile(path,sql,{mode:0o600,flag:'wx'});
    return await runLocalSql({sqlFilePath:path});
  } finally {
    await unlink(path).catch(() => {});
    await rmdir(dir).catch(() => {});
  }
}
try {
  const target=parseArgs(process.argv.slice(2));
  if (target.help) process.stdout.write(HELP);
  else process.stdout.write(await recover({target,runSql,env:process.env}));
} catch (error) {
  // Never echo flags, raw child/provider errors, SQL, routes or ciphertexts.
  const known = error instanceof RecoveryError;
  process.stderr.write(`${known ? error.code : 'operation_failed'}\n`);
  process.exitCode=known ? error.status : 1;
}
