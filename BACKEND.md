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
| `DATABASE_URL` | TLS PostgreSQL connection URL; use Supabase's **session pooler** for the persistent Node service |
| `SUPABASE_URL` | Supabase project origin, used as the JWT issuer/JWKS base |
| `PARADIGM_ADMIN_TOKEN` | Private administrator credential, at least 32 characters |
| `PORT` | Supplied by Render |

PostgreSQL TLS uses the checked-in Supabase `prod-ca-2021.crt` root with
certificate and hostname verification enabled. Keep TLS options out of
`DATABASE_URL`; the service configures the CA and `rejectUnauthorized: true`
directly for both persistence and migration connections.

`render.yaml` describes a persistent Render web service. Its `sync: false`
variables must be set in the Render dashboard; no credentials are checked in.
Render terminates public HTTPS and forwards requests to the Node process. The
backend listens on `0.0.0.0` and uses only the configured PostgreSQL database;
it has no Codespaces or user-home runtime dependency.

Apply the checked-in schema to a **new, empty** Supabase project after configuring
the production database URL:

```bash
npm run backend:migrate
```

This command only applies schema DDL and does not copy or migrate existing data.
The production server refuses to start when the schema is missing or unsupported.
Prototype/fixture nodes are not seeded into the production database; real nodes
must be registered through the authenticated administration workflow.
Do not run it against a database containing existing application tables without
reviewing the schema first.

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
