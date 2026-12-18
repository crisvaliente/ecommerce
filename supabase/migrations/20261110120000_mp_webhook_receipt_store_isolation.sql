-- Keep both legacy NULL-company and attributed receipts deduplicated.
-- Transactional DDL: writers cannot observe a gap without unique protection.
begin;

create unique index ux_mp_webhook_recepcion_x_request_id_empresa
on public.webhook_recepcion_mp (empresa_id, x_request_id)
where empresa_id is not null;

create unique index ux_mp_webhook_recepcion_provider_event_id_empresa
on public.webhook_recepcion_mp (empresa_id, provider_event_id)
where empresa_id is not null and provider_event_id is not null;

create unique index ux_mp_webhook_recepcion_x_request_id_legacy
on public.webhook_recepcion_mp (x_request_id)
where empresa_id is null;

create unique index ux_mp_webhook_recepcion_provider_event_id_legacy
on public.webhook_recepcion_mp (provider_event_id)
where empresa_id is null and provider_event_id is not null;

-- New names retain the old identifier prefixes used by duplicate classification.
drop index public.ux_mp_webhook_recepcion_x_request_id;
drop index public.ux_mp_webhook_recepcion_provider_event_id;

commit;
