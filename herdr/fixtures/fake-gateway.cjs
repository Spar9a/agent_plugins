#!/usr/bin/env node
// A stand-in LLM gateway (LiteLLM-like): /v1/models, Anthropic /v1/messages, OpenAI /v1/chat/completions.
// Prints {"port":N} once listening; requires key "sekrit" (x-api-key or Authorization: Bearer);
// appends {method, path, model, auth} per request to FAKE_GATEWAY_LOG when set.
const http = require("http");
const fs = require("fs");
const KEY = process.env.FAKE_GATEWAY_KEY || "sekrit";
const log = (rec) => { if (process.env.FAKE_GATEWAY_LOG) fs.appendFileSync(process.env.FAKE_GATEWAY_LOG, JSON.stringify(rec) + "\n"); };
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (d) => { body += d; });
  req.on("end", () => {
    let json = {}; try { json = body ? JSON.parse(body) : {}; } catch { json = {}; }
    const auth = req.headers["x-api-key"] === KEY || req.headers.authorization === `Bearer ${KEY}`;
    const url = req.url.split("?")[0];
    log({ method: req.method, path: url, model: json.model ?? null, auth });
    const send = (code, obj) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
    if (url.startsWith("/html")) { res.writeHead(502, { "content-type": "text/html" }); return res.end("<html><body>Bad gateway from nginx " + "x".repeat(400) + "</body></html>"); }
    if (!auth) return send(401, { error: { message: "bad key", type: "authentication_error" } });
    if (req.method === "GET" && (url === "/v1/models" || url === "/api/paas/v4/models")) return send(200, { object: "list", data: [{ id: "qwen3-coder-480b" }, { id: "kimi-k2" }] });
    if (req.method === "POST" && url === "/v1/messages") return send(200, { id: "msg_fake", type: "message", role: "assistant", model: json.model, content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } });
    if (req.method === "POST" && url === "/v1/chat/completions") return send(200, { id: "chatcmpl_fake", object: "chat.completion", model: json.model, choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    send(404, { error: { message: `no route ${req.method} ${url}` } });
  });
});
server.listen(Number(process.env.FAKE_GATEWAY_PORT || 0), "127.0.0.1", () => { process.stdout.write(JSON.stringify({ port: server.address().port }) + "\n"); });
