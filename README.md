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
- `GET /api/app-config` — current application name shown as the first screen heading (public)
- `GET /api/android-app.apk` — signed Android app download, labelled with the current application name (public)
- `POST /api/admin/login` — verify the admin access code and start an admin session
- `GET /api/admin/config` — admin session: app name plus crypto addresses
- `PUT /api/admin/app-name` — admin session: change the application name
- `PUT /api/admin/code` — admin session: change the admin access code
- `PUT /api/admin/addresses/:id` — admin session: update a crypto address
- `POST /api/admin/logout` — admin session: end the session

Admin data (hashed access code, application name, crypto addresses, admin sessions)
is stored in the Neon Postgres database (`admin_settings`, `crypto_addresses`,
`admin_sessions`). The Android signing key used for APK downloads lives in the
private `app_signing` table and is never exposed by any API.

## Android APK

The download arrow in the first screen header downloads `/api/android-app.apk`: a
small signed WebView shell (`android-app/`) that opens the deployed web app
(`https://grt-0-app.vercel.app`) as an installable Android application, so the web
app and its admin panel stay the single source of truth.

The download is assembled on the fly (`lib/android-apk.js`) from the prebuilt
template `public/downloads/grt0-android.apk`: the application name saved in the
admin panel is written into the binary `AndroidManifest.xml` (so the launcher label
matches the edited name), the archive is rebuilt and signed with APK Signature
Scheme v2 using the release key from `app_signing`. Because the package name and
signing certificate stay the same, each download installs as an update.

`public/downloads/grt0-android.apk` is both the template for those downloads and the
fallback used if signing is unavailable. To rebuild it after changing the Android
sources, see the environment variables at the top of `android-app/build.sh`. The
signing keystore is the app's update identity and is intentionally kept out of this
repository — store it somewhere safe, because future APKs must be signed with the
same key to install as an update.

## Development

```powershell
npm run dev
npm test
```

Do not commit API keys, trading credentials, or activation keys.
