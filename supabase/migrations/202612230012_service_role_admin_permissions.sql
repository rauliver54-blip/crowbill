-- Explicit privileges for the trusted Telegram Edge Function backend.
-- service_role is a server-only role; never expose its key to clients.
grant usage on schema public to service_role;
grant all privileges on all tables in schema public to service_role;
grant all privileges on all sequences in schema public to service_role;
