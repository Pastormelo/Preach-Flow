import http from "node:http";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { engineConfig } = require("./api/_engine.js");
const guideHandlers = new Map([
  ["/api/coach",require("./api/coach.js")],
  ["/api/draft",require("./api/draft.js")],
  ["/api/review",require("./api/review.js")],
]);
const sundayHandler = require("./api/sunday.js");
const bibleHandler = require("./api/bible.js");
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = __dirname;
const PORT = Number(process.env.PORT || 4173);
const MODEL = process.env.OPENAI_MODEL || "gpt-5.2";
const MAX_BODY = 12 * 1024 * 1024;

let JSZip = null;
try {
  JSZip = require("jszip");
} catch {
  JSZip = null;
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
};

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    if (url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url.pathname);
      return;
    }
    await serveStatic(req, res, url.pathname);
  } catch (error) {
    sendJson(res, 500, { error: error.message || "Server error" });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Preach Flow running at http://127.0.0.1:${PORT}`);
  const engine = engineConfig();
  console.log(
    engine.apiKey
      ? `Sermon Guide engine: app-provided (${engine.provider} · ${engine.model}).`
      : "Sermon Guide engine: not configured — set AI_API_KEY (or let each user add an OpenAI key).",
  );
});

async function handleApi(req, res, pathname) {
  if (req.method === "GET" && pathname === "/api/status") {
    const engine = engineConfig();
    sendJson(res, 200, {
      available: true,
      configured: Boolean(engine.apiKey),
      engineConfigured: Boolean(engine.apiKey),
      requiresUserOpenAIKey: !engine.apiKey,
      model: engine.model,
      provider: engine.provider,
      docx: Boolean(JSZip),
      googleDocs: Boolean(process.env.GOOGLE_CLIENT_ID),
      auth: Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_ANON_KEY),
      database: Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_ANON_KEY),
    });
    return;
  }

  if (pathname === "/api/sunday") {
    return sundayHandler(req, {
      setHeader: (name, value) => res.setHeader(name, value),
      status: code => ({ json: payload => sendJson(res, code, payload) }),
    });
  }

  if (req.method === "GET" && pathname === "/api/bible") {
    // Mirror the Vercel function shape so dev and production behave alike.
    await bibleHandler(
      { url: req.url, method: req.method },
      { status: (code) => ({ json: (payload) => sendJson(res, code, payload) }) },
    );
    return;
  }

  if (req.method === "GET" && pathname === "/api/config") {
    sendJson(res, 200, {
      googleClientId: process.env.GOOGLE_CLIENT_ID || "",
      supabaseUrl: process.env.SUPABASE_URL || "",
      supabaseAnonKey: process.env.SUPABASE_ANON_KEY || "",
    });
    return;
  }

  if (req.method === "POST" && guideHandlers.has(pathname)) {
    req.body = await readJsonBody(req);
    return guideHandlers.get(pathname)(req, {
      status: code => ({ json: payload => sendJson(res,code,payload) }),
    });
  }

  if (req.method === "POST" && pathname === "/api/extract-docx") {
    if (!JSZip) {
      sendJson(res, 200, {
        text: "",
        error: "DOCX extraction is not available in this runtime.",
      });
      return;
    }
    const buffer = await readBuffer(req);
    const { docxHelpers } = require("./api/extract-docx.js");
    const documentXml = await docxHelpers.loadDocumentXml(buffer);
    sendJson(res, 200, {
      text: documentXml ? docxHelpers.xmlToText(documentXml) : "",
      html: documentXml ? docxHelpers.xmlToHtml(documentXml) : "",
    });
    return;
  }

  sendJson(res, 404, { error: "Not found" });
}

async function serveStatic(req, res, pathname) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendJson(res, 405, { error: "Method not allowed" });
    return;
  }

  const filePath = safeFilePath(pathname === "/" ? "/index.html" : pathname === "/app" ? "/app.html" : pathname === "/philosophy" ? "/philosophy.html" : pathname);
  if (!filePath) {
    sendText(res, 403, "Forbidden", "text/plain; charset=utf-8");
    return;
  }

  try {
    const data = await readFile(filePath);
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream",
    });
    if (req.method !== "HEAD") res.end(data);
    else res.end();
  } catch {
    sendText(res, 404, "Not found", "text/plain; charset=utf-8");
  }
}

function safeFilePath(pathname) {
  const decoded = decodeURIComponent(pathname);
  const joined = path.normalize(path.join(ROOT, decoded));
  const relative = path.relative(ROOT, joined);
  if (relative.startsWith("..") || path.isAbsolute(relative)) return null;
  return joined;
}

function sendJson(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function sendText(res, status, text, contentType) {
  res.writeHead(status, { "Content-Type": contentType });
  res.end(text);
}

function readJsonBody(req) {
  return readBuffer(req).then((buffer) => {
    if (!buffer.length) return {};
    return JSON.parse(buffer.toString("utf8"));
  });
}

function readBuffer(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error("Request body is too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}


