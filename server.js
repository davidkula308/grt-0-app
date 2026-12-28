const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { Pool } = require("pg");
const { buildSignedApk, sanitizeLabel } = require("./lib/android-apk");

const app = express();
const port = process.env.PORT || 3000;

app.set("trust proxy", 1);

const pool = process.env.DATABASE_URL
  ? new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL) ? false : { rejectUnauthorized: false },
      max: 5,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
    })
  : null;

if (pool) {
  pool.on("error", (err) => console.error("Postgres pool error:", err.message));
}

const SESSION_TTL_SECONDS = 60 * 60 * 12;
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 8;
const loginAttempts = new Map();

const ADDRESS_RULES = {
  usdt: { hint: "a TRC20 address starting with T (34 characters)", pattern: /^T[1-9A-HJ-NP-Za-km-z]{33}$/ },
  eth: { hint: "an Ethereum address starting with 0x (42 characters)", pattern: /^0x[a-fA-F0-9]{40}$/ },
  btc: { hint: "a Bitcoin address starting with bc1, 1, or 3", pattern: /^(bc1[a-z0-9]{25,62}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/ },
};

const DEFAULT_APP_NAME = "Bot";
const APP_NAME_MAX_LENGTH = 40;

app.use(express.json({ limit: "16kb" }));
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  next();
});
app.use(express.static(path.join(__dirname, "public")));

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function scryptAsync(password, salt, keylen) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

async function hashAccessCode(code) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = (await scryptAsync(code, salt, 64)).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

async function verifyAccessCode(code, stored) {
  const parts = String(stored || "").split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const expected = Buffer.from(parts[2], "hex");
  if (!expected.length) return false;
  const candidate = await scryptAsync(code, parts[1], expected.length);
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

function loginAttemptState(ip) {
  const now = Date.now();
  let entry = loginAttempts.get(ip);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + LOGIN_WINDOW_MS };
    loginAttempts.set(ip, entry);
  }
  return entry;
}

async function requireAdmin(req, res, next) {
  try {
    const header = req.get("authorization") || "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!token || token.length > 128 || !pool) {
      return res.status(401).json({ error: "Admin authentication required." });
    }
    const { rows } = await pool.query(
      "SELECT token_hash FROM admin_sessions WHERE token_hash = $1 AND expires_at > now()",
      [sha256(token)]
    );
    if (!rows.length) {
      return res.status(401).json({ error: "Admin session expired. Enter the access code again." });
    }
    req.adminTokenHash = rows[0].token_hash;
    next();
  } catch (err) {
    next(err);
  }
}

app.get("/api/health", (req, res) => {
  res.json({ status: "ok", service: "GRT.0 API", timestamp: new Date().toISOString() });
});

app.get("/api/state", (req, res) => {
  res.json({ running: false, paused: false, pair: "EUR/USD", lastSync: null });
});

app.get(
  "/api/payment-options",
  asyncRoute(async (req, res) => {
    if (!pool) return res.status(503).json({ error: "Payment options unavailable." });
    const { rows } = await pool.query(
      "SELECT id, label, network, address FROM crypto_addresses ORDER BY sort_order ASC, id ASC"
    );
    res.json({ options: rows });
  })
);

app.get(
  "/api/app-config",
  asyncRoute(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (!pool) return res.json({ appName: DEFAULT_APP_NAME });
    try {
      const { rows } = await pool.query("SELECT app_name FROM admin_settings WHERE id = 1");
      res.json({ appName: rows.length ? rows[0].app_name : DEFAULT_APP_NAME });
    } catch (err) {
      console.error("App config error:", err.message);
      res.json({ appName: DEFAULT_APP_NAME });
    }
  })
);

app.post(
  "/api/admin/login",
  asyncRoute(async (req, res) => {
    if (!pool) return res.status(503).json({ error: "Admin panel unavailable." });
    const attempt = loginAttemptState(req.ip || "unknown");
    if (attempt.count >= LOGIN_MAX_ATTEMPTS) {
      const mins = Math.max(1, Math.ceil((attempt.resetAt - Date.now()) / 60000));
      return res.status(429).json({ error: `Too many attempts. Try again in ${mins} min.` });
    }
    const code = typeof req.body?.code === "string" ? req.body.code.trim() : "";
    if (!code || code.length > 256) {
      attempt.count += 1;
      return res.status(400).json({ error: "Enter the admin access code." });
    }
    const { rows } = await pool.query("SELECT access_code_hash FROM admin_settings WHERE id = 1");
    if (!rows.length) return res.status(503).json({ error: "Admin access code is not configured." });
    const ok = await verifyAccessCode(code, rows[0].access_code_hash);
    if (!ok) {
      attempt.count += 1;
      return res.status(401).json({ error: "Incorrect admin access code." });
    }
    loginAttempts.delete(req.ip || "unknown");
    const token = crypto.randomBytes(32).toString("hex");
    await pool.query("DELETE FROM admin_sessions WHERE expires_at <= now()");
    await pool.query(
      "INSERT INTO admin_sessions (token_hash, expires_at) VALUES ($1, now() + make_interval(secs => $2))",
      [sha256(token), SESSION_TTL_SECONDS]
    );
    res.json({ token, expiresInSeconds: SESSION_TTL_SECONDS });
  })
);

app.get(
  "/api/admin/config",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const { rows: addresses } = await pool.query(
      "SELECT id, label, network, address FROM crypto_addresses ORDER BY sort_order ASC, id ASC"
    );
    const { rows: settings } = await pool.query("SELECT app_name, updated_at FROM admin_settings WHERE id = 1");
    res.json({
      addresses,
      appName: settings[0] ? settings[0].app_name : DEFAULT_APP_NAME,
      codeUpdatedAt: settings[0] ? settings[0].updated_at : null,
    });
  })
);

app.put(
  "/api/admin/code",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const newCode = typeof req.body?.newCode === "string" ? req.body.newCode.trim() : "";
    if (newCode.length < 6) return res.status(400).json({ error: "Access code must be at least 6 characters." });
    if (newCode.length > 128) return res.status(400).json({ error: "Access code must be 128 characters or fewer." });
    const hash = await hashAccessCode(newCode);
    const result = await pool.query(
      "UPDATE admin_settings SET access_code_hash = $1, updated_at = now() WHERE id = 1",
      [hash]
    );
    if (!result.rowCount) return res.status(503).json({ error: "Admin access code is not configured." });
    await pool.query("DELETE FROM admin_sessions WHERE token_hash <> $1", [req.adminTokenHash]);
    res.json({ ok: true });
  })
);

app.put(
  "/api/admin/app-name",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const raw = typeof req.body?.appName === "string" ? req.body.appName : "";
    const appName = raw.trim();
    if (!appName) return res.status(400).json({ error: "Enter an application name." });
    if (appName.length > APP_NAME_MAX_LENGTH) {
      return res.status(400).json({ error: `Application name must be ${APP_NAME_MAX_LENGTH} characters or fewer.` });
    }
    if (/[\u0000-\u001f\u007f]/.test(appName)) {
      return res.status(400).json({ error: "Application name contains unsupported characters." });
    }
    const result = await pool.query(
      "UPDATE admin_settings SET app_name = $1, updated_at = now() WHERE id = 1 RETURNING app_name",
      [appName]
    );
    if (!result.rowCount) return res.status(503).json({ error: "Admin settings are not configured." });
    res.json({ ok: true, appName: result.rows[0].app_name });
  })
);

app.put(
  "/api/admin/addresses/:id",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const id = String(req.params.id || "");
    const rule = ADDRESS_RULES[id];
    if (!rule) return res.status(404).json({ error: "Unknown payment method." });
    const { rows: existing } = await pool.query("SELECT label FROM crypto_addresses WHERE id = $1", [id]);
    if (!existing.length) return res.status(404).json({ error: "Unknown payment method." });
    const address = typeof req.body?.address === "string" ? req.body.address.trim() : "";
    if (!address || address.length > 128) {
      return res.status(400).json({ error: "Enter a valid wallet address." });
    }
    if (!rule.pattern.test(address)) {
      return res.status(400).json({ error: `That does not look like ${rule.hint} — ${existing[0].label} address was not saved.` });
    }
    const { rows } = await pool.query(
      "UPDATE crypto_addresses SET address = $1, updated_at = now() WHERE id = $2 RETURNING id, label, network, address",
      [address, id]
    );
    res.json({ option: rows[0] });
  })
);

let apkTemplateCache = null;
let signingMaterialCache = null;
let builtApkCache = { label: null, apk: null };

async function readApkTemplate() {
  if (apkTemplateCache) return apkTemplateCache;
  try {
    apkTemplateCache = fs.readFileSync(path.join(__dirname, "public", "downloads", "grt0-android.apk"));
    return apkTemplateCache;
  } catch (err) {
    if (!process.env.VERCEL_URL) throw err;
    // Serverless bundles normally include the file; if not, read the deployed copy.
    const response = await fetch(`https://${process.env.VERCEL_URL}/downloads/grt0-android.apk`);
    if (!response.ok) throw err;
    apkTemplateCache = Buffer.from(await response.arrayBuffer());
    return apkTemplateCache;
  }
}

async function readSigningMaterial() {
  if (!signingMaterialCache) {
    const { rows } = await pool.query("SELECT private_key_pem, certificate_der FROM app_signing WHERE id = 1");
    if (!rows.length) throw new Error("Android signing key is not configured.");
    signingMaterialCache = {
      privateKeyPem: rows[0].private_key_pem,
      certificateDer: Buffer.from(rows[0].certificate_der, "base64"),
    };
  }
  return signingMaterialCache;
}

async function currentAppName() {
  if (!pool) return DEFAULT_APP_NAME;
  try {
    const { rows } = await pool.query("SELECT app_name FROM admin_settings WHERE id = 1");
    return rows.length ? rows[0].app_name : DEFAULT_APP_NAME;
  } catch (err) {
    console.error("App name lookup error:", err.message);
    return DEFAULT_APP_NAME;
  }
}

function apkFileName(appName) {
  const slug = sanitizeLabel(appName).replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return `${slug || "Bot"}.apk`;
}

async function signedApkFor(appName) {
  const label = sanitizeLabel(appName);
  if (builtApkCache.label === label && builtApkCache.apk) return builtApkCache.apk;
  const signing = await readSigningMaterial();
  const { apk } = buildSignedApk({
    templateApk: await readApkTemplate(),
    appName: label,
    privateKeyPem: signing.privateKeyPem,
    certificateDer: signing.certificateDer,
  });
  builtApkCache = { label, apk };
  return apk;
}

app.get(
  "/api/android-app.apk",
  asyncRoute(async (req, res) => {
    const appName = await currentAppName();
    res.setHeader("Content-Type", "application/vnd.android.package-archive");
    res.setHeader("Cache-Control", "no-store");
    try {
      const apk = await signedApkFor(appName);
      const fileName = apkFileName(appName);
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${fileName}"; filename*=UTF-8''${encodeURIComponent(sanitizeLabel(appName) + ".apk")}`
      );
      res.setHeader("Content-Length", apk.length);
      res.end(apk);
    } catch (err) {
      console.error("Android APK build error:", err.message);
      try {
        const template = await readApkTemplate();
        res.setHeader("Content-Disposition", 'attachment; filename="Bot.apk"');
        res.setHeader("Content-Length", template.length);
        res.end(template);
      } catch (templateError) {
        console.error("Android APK template error:", templateError.message);
        res.removeHeader("Content-Type");
        res.status(503).json({ error: "Android app download is temporarily unavailable." });
      }
    }
  })
);

app.post(
  "/api/admin/logout",
  requireAdmin,
  asyncRoute(async (req, res) => {
    await pool.query("DELETE FROM admin_sessions WHERE token_hash = $1", [req.adminTokenHash]);
    res.json({ ok: true });
  })
);

app.use((req, res, next) => {
  if (req.method === "GET" && req.accepts("html") && !req.path.startsWith("/api")) {
    return res.sendFile(path.join(__dirname, "public", "index.html"));
  }
  next();
});

app.use((err, req, res, next) => {
  if (!req.path.startsWith("/api/")) return next(err);
  console.error("API error:", err.message);
  if (res.headersSent) return next(err);
  const status = err.type === "entity.parse.failed" ? 400 : 500;
  res.status(status).json({ error: status === 400 ? "Invalid JSON body." : "Something went wrong. Try again." });
});

if (require.main === module) {
  app.listen(port, () => {
    console.log(`GRT.0 app listening at http://localhost:${port}`);
  });
}

module.exports = app;
