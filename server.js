const express = require("express");
const path = require("path");

const app = express();
const port = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

app.get("/api/health", (req, res) => {
  res.json({ status: "ok", service: "GRT.0 API", timestamp: new Date().toISOString() });
});

app.get("/api/state", (req, res) => {
  res.json({ running: false, paused: false, pair: "EUR/USD", lastSync: null });
});

app.use((req, res, next) => {
  if (req.method === "GET" && req.accepts("html") && !req.path.startsWith("/api")) {
    return res.sendFile(path.join(__dirname, "public", "index.html"));
  }
  next();
});

if (require.main === module) {
  app.listen(port, () => {
    console.log(`GRT.0 app listening at http://localhost:${port}`);
  });
}

module.exports = app;
