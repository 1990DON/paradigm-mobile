# Backend and Deployment

## Local development

Use the SQLite reference backend and a private development token:

```bash
export NODE_ENV=development
export PARADIGM_DEV_TOKEN='replace-with-a-local-random-token'
npm run backend:start
```

The backend binds to loopback (`127.0.0.1:8787`) and stores its reference database
at `.data/paradigm-stage75.sqlite`. Override with `PARADIGM_DB_PATH` and
`PARADIGM_PORT`. The Expo app uses this auth mode only when
`EXPO_PUBLIC_BACKEND_AUTH_MODE=development`; the development token is local-only.

Run API and persistence integration tests with `npm run backend:test`.

## Production backend

Production uses PostgreSQL and validates Supabase Auth access tokens on every
authenticated API request. It derives the user ID from the signed token subject;
request bodies never choose the authenticated user. JWTs must use a supported
asymmetric signing key (ES256, ES384, RS256, RS384, or EdDSA), the
`authenticated` role and audience, the configured Supabase issuer, and required
expiration/issued-at claims. The API obtains public signing keys from Supabase's
JWKS endpoint. Do not configure a legacy shared API token or expose a Supabase
service-role key to the mobile application.

Required Render environment variables:

| Variable | Use |
|---|---|
| `NODE_ENV=production` | Selects the production-only server |
| `DATABASE_URL` | TLS PostgreSQL URL for the dedicated `paradigm_runtime` role; use Supabase's **session pooler** |
| `NODE_ADMIN_DATABASE_URL` | TLS PostgreSQL URL for the separate `paradigm_node_admin` role |
| `SUPABASE_URL` | Supabase project origin, used as the JWT issuer/JWKS base |
| `PARADIGM_ADMIN_TOKEN` | Private administrator credential, at least 32 characters |
| `PORT` | Supplied by Render |

PostgreSQL TLS uses the checked-in Supabase `prod-ca-2021.crt` root with
certificate and hostname verification enabled. Keep TLS options out of
database URLs; the service configures the CA and `rejectUnauthorized: true`
directly for runtime, node-administration, and migration connections.

`render.yaml` describes a persistent Render web service. Its `sync: false`
variables must be set in the Render dashboard; no credentials are checked in.
Render terminates public HTTPS and forwards requests to the Node process. The
backend listens on `0.0.0.0` and uses only the configured PostgreSQL database;
it has no Codespaces or user-home runtime dependency.

Provision the `paradigm_runtime` and `paradigm_node_admin` PostgreSQL login roles
before applying the schema. Both must be non-owners, non-superusers, and
`NOBYPASSRLS`; neither may inherit an elevated role. Store each role's connection
URL separately. The runtime role receives user-scoped data access and read-only
node access. The node-administration role receives access only to `nodes` and
`node_registry`. The migration credential is a separate administrative secret
and must not be configured on the running service.

Create the two application roles through an approved database-administration
path, then set their passwords in the database secret manager (never in source
control or the migration file):

```sql
CREATE ROLE paradigm_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE paradigm_node_admin LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
```

The Node PostgreSQL driver does not inherit the caller's Supabase JWT context.
After the API verifies the bearer token, it sets `request.jwt.claim.sub` with
`set_config(..., true)` inside each user-scoped transaction, then verifies the
identity before querying. The Paradigm-owned `public.paradigm_auth_uid()`
security-definer function delegates to Supabase's `auth.uid()` without granting
the runtime role access to the managed `auth` schema. It has no arguments, an
empty `search_path`, and execute permission only for `paradigm_runtime`;
authenticated-role RLS policies continue to call Supabase's `auth.uid()`
directly. The transaction-local claim is cleared by commit or rollback,
preventing identity reuse across pooled connections. Client-supplied user IDs
are not used to establish this context. A holder of the runtime database
credential can set PostgreSQL custom claims directly, so that credential must
remain server-only and must never be exposed to mobile clients.

Apply the checked-in schema to a **new, empty** Supabase project only after
configuring all three distinct runtime, node-administration, and migration URLs
in the migration environment:

```bash
npm run backend:migrate
```

`backend:migrate` reads `MIGRATION_DATABASE_URL`, distinct from the runtime role,
and applies schema DDL only; it does not copy existing data or create PostgreSQL
roles. Migration 001 grants the runtime role only the table operations required
by the API, scopes user records and writes with RLS, and leaves global node
registry writes to the separate node-administration role. Direct Supabase
`anon`/`authenticated` roles retain no writes; authenticated users can select
only their own user, session, observation, event, and XP rows.

The production server verifies both restricted connection roles and refuses to
start if either is a table owner, superuser, `BYPASSRLS` role, or inherits
`BYPASSRLS`, or can create objects in the public schema. It also refuses to use
one database role for runtime and node administration. Prototype/fixture nodes
are not seeded into production; real nodes must be registered through the
authenticated administration workflow.
Do not run the migration against a database containing existing application
tables without reviewing the schema first.

## Standalone iOS app

`eas.json` contains development, preview, and production build profiles.
Configure these EAS environment variables for the target build profile:

```text
EXPO_PUBLIC_BACKEND_ORIGIN=https://<your-render-service>
EXPO_PUBLIC_BACKEND_AUTH_MODE=supabase
EXPO_PUBLIC_SUPABASE_URL=https://<your-project>.supabase.co
EXPO_PUBLIC_SUPABASE_ANON_KEY=<the-project-public-anon-key>
```

The public anon key is intended for app clients and is not a service credential.
The app stores access and refresh tokens in iOS Keychain via Expo SecureStore;
the backend validates access tokens independently. Set and verify the iOS bundle
identifier in `app.json` against the Apple Developer account before creating a
standalone build. No EAS build or store submission is performed by this repository
configuration.

## Economy and evidence boundaries

The live Stage 6 walking policy remains 5 XP/km. Presence and participation reward
policies remain disabled; the 12 city interaction modes remain read-only preview
catalog entries. Production does not accept client-asserted verified evidence or
the trusted development fixture. Walking submissions can be retained as
unverified evidence, but production XP requires an independently approved and
tested verification path before field use.

## Validation

```bash
npx tsc --noEmit
npm test
```
