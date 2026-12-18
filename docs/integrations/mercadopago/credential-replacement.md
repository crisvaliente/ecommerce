# Controlled local TEST credential replacement

Operator-only, after independent verification/review and separate human authorization.
No production activation, linked DB, service/tunnel start, migration or payment is part
of this procedure. Agents must not read tokens, signing secrets, env files or keys,
run these commands against the application DB, or request secrets through chat.
`set` remains INSERT-only; `keygen` remains unchanged.

## Choose the operation explicitly

- `rotate-test`: current and new seller IDs **must match**. Replaces the two
  credentials, not seller identity. A token for another seller fails validation.
- `switch-seller-test`: current and new seller IDs **must differ**. This is an
  explicit persisted identity transition, not token rotation inferred from input.
- `restore-test`: restores the prior encrypted credentials and seller from a
  local snapshot, only while the configuration still matches its expected post-state.
- `inspect-test`: prints only current TEST seller, key version and state digest.
  It never prints credentials, ciphertexts or the webhook route.

All four require an exact company UUID, `--mode test --target local`, and the
existing local adapter's explicit `ALLOW_LOCAL_SUPABASE_MUTATIONS=1` opt-in. The
adapter checks local Supabase/container identity before SQL. The mutating commands
also require expected current/new seller IDs, key version and a fresh state digest.
The row must be active TEST. No token-prefix guessing: replacement checks
`GET /users/me` for the expected numeric seller, `site_id=MLU` and
an array-valued `tags` containing `"test_user"`, with an eight-second deadline
including response body parsing. A synthetic `test_user` boolean is not trusted.
Redirects and raw provider/SQL errors are refused/suppressed.

## Private human procedure (not agent execution)

1. Privately confirm the intended UUID and both seller IDs. For FG the store slug
   is `fg-herramientas`; the CLI accepts its UUID, never a slug. Prior-seller
   Activity inspection was **explicitly waived**, not passed; do not require it
   again or infer zero pending payments. Confirm the new credentials belong to the
   intended TEST account/application and retain them privately. No passwords,
   tokens, codes or screenshots containing secrets in chat.
2. Keep the existing matching public/private keypair and `key_version`. This tool
   does not generate keys, read a private key, restart a runtime or prove the
   supplied public key matches the runtime. The human must confirm that binding.
3. Prepare an owner-only (`0700`), canonical, non-symlink directory outside the
   repository for rollback. Choose a **new** absolute snapshot filename. Do not
   use a shared writable directory or edit snapshots. Snapshots contain the old
   sealed credentials and sensitive route metadata, **not plaintext token or
   signing secret**. They require the retained matching runtime private key to
   become usable credentials. They are not a way to recover a revoked token.
4. Run the read-only inspection privately:

   ```bash
   ALLOW_LOCAL_SUPABASE_MUTATIONS=1 pnpm mp:credentials inspect-test \
     --empresa <uuid> --mode test --target local
   ```

5. Use the resulting digest/key version and exact seller IDs with the selected
   operation. Example below is an explicit identity switch; for a same-seller
   rotation use `rotate-test` and equal IDs. Substitute placeholders privately.
   Disable tracing and use hidden stdin prompts (variables are **not exported**):

   ```bash
   set +x; set +v; set +a
   export -n ACCESS_TOKEN WEBHOOK_SECRET
   read -rsp 'New TEST access token: ' ACCESS_TOKEN; printf '\n'
   read -rsp 'New TEST signing secret: ' WEBHOOK_SECRET; printf '\n'
   printf '%s\n%s\n' "$ACCESS_TOKEN" "$WEBHOOK_SECRET" |
     ALLOW_LOCAL_SUPABASE_MUTATIONS=1 pnpm mp:credentials switch-seller-test \
       --empresa <uuid> --mode test --target local \
       --current-seller <old-id> --new-seller <new-id> --key-version <version> \
       --expected-state <digest> --public-key-file <matching-public-pem> \
       --backup-file /absolute/private-directory/new-snapshot.json
   unset ACCESS_TOKEN WEBHOOK_SECRET
   ```

6. Inspect again for reversible readback. Success means local configuration
   updated, **not** provider payment acceptance or signing-secret validation.
   After independent approval, future payment acceptance uses a **NEW order**.
   Do not retry/reassign an old order to the new seller.

## Rollback and concurrency

Before mutation, the tool exclusively creates and flushes a `0600` snapshot
(`wx`: no overwrite or final symlink following) in the validated private parent.
Restores open with `O_NOFOLLOW`, check regular-file ownership/permissions/size,
and validate tenant, mode, seller, key version and the complete expected post-row.
Snapshots are trusted owner-local artifacts, not authenticated imports: never
accept a snapshot supplied or edited by another person/process.

SQL locks exactly that company configuration and compares its entire row **and
xmin** before updating; a stale read/concurrent edit fails atomically. Only seller,
sealed token/signing secret and rotation/update timestamps change. Restore advances
revision timestamps instead of restoring an old revision (no tool-driven ABA).
Company, route, previous-secret grace fields, keypair/version, creation timestamp,
orders, attempts and receipts remain untouched. No history deletion, cancellation,
refund or provider mutation occurs.

To reverse, inspect for a fresh digest, then run privately, without secret stdin:

```bash
ALLOW_LOCAL_SUPABASE_MUTATIONS=1 pnpm mp:credentials restore-test \
  --empresa <uuid> --mode test --target local \
  --current-seller <post-operation-id> --new-seller <original-id> \
  --key-version <version> --expected-state <fresh-digest> \
  --backup-file /absolute/private-directory/new-snapshot.json
```

A newer operation, another tenant, or already-consumed rollback state is refused.
The snapshot is retained, never overwritten/deleted automatically. A failed CAS
can leave an unused snapshot; do not reuse its filename. A transport failure may
leave commit outcome uncertain: inspect privately before deciding anything, never
blindly retry or bypass the checks. Rollback does not verify old provider validity
and cannot reverse payments or provider-side revocation.

## Exposed webhook route: separate decision, NOT remedied here

The old route was exposed. HMAC verification remains required, but replacing
credentials/seller does **not** repair route disclosure. This tool deliberately
preserves the route and offers **no route-renewal command**. Before any new payment,
the parent must offer the human the explicit separate choice:

- temporarily retain the exposed route, acknowledging the residual disclosure
  and seller-transition limitations; or
- authorize a separately reviewed route-renewal operation and coordinated provider
  application configuration, with private route delivery and rollback/readback.

Do not claim the exposure resolved, print the route in agent output, or silently
rotate it. Renewal affects application settings **and future preferences**; existing
preferences retain their old `notification_url`. No alias/old-route compatibility
is added here. Prior-seller notifications are **not guaranteed** to continue after
seller switch or route renewal: old preferences need the old route, old credentials
may no longer fetch their payments, and stamped old sellers are rejected by design.
Keeping a previous signing secret does not override these identity checks.
The waived Activity check leaves uncertainty about prior obligations. Preserve all
history and disclose this limitation rather than rewriting old attempts.
