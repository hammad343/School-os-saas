// PROD DEPLOY — custom Next.js server (Hostinger Node.js entry file).
// Listens on process.env.PORT (assigned by Hostinger) or 3000 locally.
const { createServer } = require("http");
const { parse } = require("url");
const next = require("next");

const port = parseInt(process.env.PORT || "3000", 10);
const app = next({ dev: false });
const handle = app.getRequestHandler();

app.prepare().then(() => {
  createServer((req, res) => {
    const parsedUrl = parse(req.url, true);
    handle(req, res, parsedUrl);
  }).listen(port, () => {
    console.log(`School OS prod server ready on port ${port}`);
  });
});
