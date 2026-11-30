import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { classify as mockClassify } from "./mock-ai.mjs";

const html = await readFile(new URL("./index.html", import.meta.url));
const pageScript = await readFile(new URL("./page.mjs", import.meta.url));

const AI_TIMEOUT_MS = 300;
const TOPICS = new Set(["delivery", "pricing", "other"]);
const MANUAL_REVIEW = { status: "manual_review", topic: null, draft: null };

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

// null: заявку нельзя разбирать (битый JSON, нет text, не строка, одни пробелы).
function parseText(rawBody) {
  try {
    const text = JSON.parse(rawBody)?.text;
    return typeof text === "string" && text.trim() ? text : null;
  } catch {
    return null;
  }
}

// Единственное место, где ответ модели проверяется и становится результатом API.
function parseAiReply(rawReply) {
  const reply = JSON.parse(rawReply);
  if (!TOPICS.has(reply?.topic)) throw new Error("unknown topic");
  if (typeof reply.draft !== "string" || !reply.draft.trim()) throw new Error("empty draft");
  return { status: "ready", topic: reply.topic, draft: reply.draft };
}

// race нужен в дополнение к signal: модель может не реагировать на отмену.
async function withTimeout(run, ms) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error("AI timeout"));
      controller.abort();
    }, ms);
  });
  try {
    return await Promise.race([run(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function triage(text, classify) {
  try {
    return parseAiReply(await withTimeout((signal) => classify(text, { signal }), AI_TIMEOUT_MS));
  } catch {
    return MANUAL_REVIEW;
  }
}

export function createApp({ classify = mockClassify } = {}) {
  return createServer(async (request, response) => {
    if (request.method === "GET" && request.url === "/") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(html);
      return;
    }
    if (request.method === "GET" && request.url === "/page.mjs") {
      response.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" });
      response.end(pageScript);
      return;
    }
    if (request.method !== "POST" || request.url !== "/api/triage") {
      return json(response, 404, { status: "not_found" });
    }
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const text = parseText(Buffer.concat(chunks).toString("utf8"));
      if (text === null) return json(response, 400, { status: "invalid_input" });
      return json(response, 200, await triage(text, classify));
    } catch {
      return json(response, 500, { status: "server_error" });
    }
  });
}
