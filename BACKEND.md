# Stage 7.5 Development Backend

Start on loopback with an environment-configured development token:

```bash
export PARADIGM_DEV_TOKEN='replace-with-a-local-development-token'
npm run backend:start
```

The default database is `.data/paradigm-stage75.sqlite`, and the default loopback port is `8787`.
Override them with `PARADIGM_DB_PATH` and `PARADIGM_PORT`. `PARADIGM_DEV_USER` defaults to `dev-user`.

Run the real SQLite and HTTP integration suite:

```bash
npm run backend:test
```

Health does not require authentication. All other endpoints require `x-api-key` containing
`PARADIGM_DEV_TOKEN`.

SQLite is a development/reference persistence adapter only. It does not provide production
multi-instance isolation, distributed locking, HA durability, or production authentication.

## Stage 7.6 mobile development connection

For Expo Go, configure only the HTTPS origin of a private development forwarding endpoint:

```bash
export EXPO_PUBLIC_BACKEND_ORIGIN='https://your-private-development-origin'
npx expo start
```

Do not put `PARADIGM_DEV_TOKEN` or `PARADIGM_ADMIN_TOKEN` in `EXPO_PUBLIC_*` variables.
Enter the development API token in the mobile backend panel. The token is stored locally with
AsyncStorage and is not committed or placed in application source.

Register no real pilot node through this workflow until independently established geography and
approved provenance are available. Prototype node records remain unverified legacy identities.

The backend node-administration route is:

```text
POST /v1/admin/nodes
x-admin-token: $PARADIGM_ADMIN_TOKEN
```

It accepts the existing canonical Node record under `canonical`, plus `category`,
`geographicSource`, and `provenance`. Verified canonical geography requires a valid point inside
a valid polygon boundary. This route is not public.
