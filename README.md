# GRT.0 App

A mobile-first trading dashboard with a Node.js and Express backend.

## Run locally

```powershell
npm install
npm start
```

Open http://localhost:3000.

## API

- `GET /api/health` — service health and timestamp
- `GET /api/state` — initial bot state
- `GET /api/payment-options` — current crypto payment addresses (public)
- `POST /api/admin/login` — verify the admin access code and start an admin session
- `GET /api/admin/config` — admin session: list crypto addresses
- `PUT /api/admin/code` — admin session: change the admin access code
- `PUT /api/admin/addresses/:id` — admin session: update a crypto address
- `POST /api/admin/logout` — admin session: end the session

Admin data (hashed access code, crypto addresses, admin sessions) is stored in the
Neon Postgres database (`admin_settings`, `crypto_addresses`, `admin_sessions`).

## Development

```powershell
npm run dev
npm test
```

Do not commit API keys, trading credentials, or activation keys.
