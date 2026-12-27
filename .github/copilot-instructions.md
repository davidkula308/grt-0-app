# GRT.0 workspace instructions

- Use plain HTML/CSS/JavaScript in `public/index.html` unless the user approves a framework migration.
- The Express backend lives in `server.js` and should expose JSON APIs under `/api`.
- Keep the mobile-first UI behavior and preserve existing broker, bot, setup, account, and stats flows.
- Do not store real trading credentials or activation keys in source control.
- Run `npm install`, `npm test`, and `npm start` after backend changes.
