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

## Development

```powershell
npm run dev
npm test
```

Do not commit API keys, trading credentials, or activation keys.
