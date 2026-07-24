/**
 * Private, stateful Claude Code control plane for the reverse Mac bridge.
 *
 * The bridge itself is only reachable through the SSH tunnel and requires its
 * token. This module adds durable chats and an SSE event feed without opening
 * any new listener or granting a browser direct access to the Mac.
 */

"use strict";

import { spawn } from "node:child_process";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";

const MAX_SESSIONS = 200;
const MAX_MESSAGE_CHARS = 100_000;
const MAX_EVENTS_PER_MESSAGE = 400;
const MAX_REQUEST_BYTES = 24 * 1024 * 1024;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_ATTACHMENTS = 5;
const SAVE_DEBOUNCE_MS = 1_000;
const TURN_TIMEOUT_MS = 45 * 60_000;
const MODELS = [
  { id: "sonnet", label: "Sonnet 5 · DeepKey", cli: "sonnet" },
  { id: "fable", label: "Fable 5 · DeepKey", cli: "fable" },
];
const DEEPKEY_ROUTER_URL = "http://127.0.0.1:4318";

function json(res, status, value) {
  const data = JSON.stringify(value);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(data);
}

function sanitizeText(value, max = MAX_MESSAGE_CHARS) {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function sendEvent(res, event) {
  res.write(`data: ${JSON.stringify(event)}\n\n`);
}

function parseBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let raw = "";
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error("corps de requête trop volumineux"));
        req.destroy();
        return;
      }
      raw += chunk.toString("utf8");
    });
    req.on("end", () => {
      try { resolve(raw ? JSON.parse(raw) : {}); }
      catch { reject(new Error("JSON invalide")); }
    });
    req.on("error", reject);
  });
}

/** @param {{ home: string, loginPath: string, routerPath: string, settingsPath: string, log: (...a: any[]) => void }} config */
export function createClaudeControl(config) {
  const stateFile = process.env.CLAUDE_CONTROL_STATE_FILE || join(config.home, ".lahaut-bridge", "claude-control.json");
  const listeners = new Set();
  const running = new Map();
  let state = { version: 1, sessions: [] };
  let saveTimer = null;
  let routerStart = null;
  let capabilitiesCache = null;

  const emit = (event) => {
    for (const listener of listeners) {
      try { sendEvent(listener, event); } catch { listeners.delete(listener); }
    }
  };

  const snapshot = (session) => ({
    id: session.id,
    title: session.title,
    model: session.model,
    effort: session.effort || "xhigh",
    claudeSessionId: session.claudeSessionId || null,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    status: session.status,
    usage: session.usage || null,
  });

  const persist = async () => {
    await mkdir(dirname(stateFile), { recursive: true, mode: 0o700 });
    const tmp = `${stateFile}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(tmp, `${JSON.stringify(state)}\n`, { mode: 0o600 });
    await rename(tmp, stateFile);
  };
  const schedulePersist = () => {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      persist().catch((error) => config.log("claude state save failed", error.message));
    }, SAVE_DEBOUNCE_MS);
  };
  const touch = (session) => { session.updatedAt = new Date().toISOString(); };
  const find = (id) => state.sessions.find((session) => session.id === id) || null;

  const profileEnv = () => ({
    ...process.env,
    PATH: config.loginPath,
    FORCE_COLOR: "0",
    ANTHROPIC_BASE_URL: DEEPKEY_ROUTER_URL,
    ANTHROPIC_API_KEY: "local-deepkey-router",
    ANTHROPIC_MODEL: "claude-sonnet-5",
    ANTHROPIC_DEFAULT_SONNET_MODEL: "claude-sonnet-5",
    ANTHROPIC_DEFAULT_FABLE_MODEL: "claude-fable-5",
    ANTHROPIC_DEFAULT_HAIKU_MODEL: "claude-sonnet-5",
    CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: "1",
  });

  const workspace = () => resolve(process.env.CLAUDE_WORKSPACE || process.cwd());
  const uploadsRoot = () => join(workspace(), ".claude", "aaclaude-uploads");
  const uploadDirectory = (session) => join(uploadsRoot(), session.id);

  const commandArgs = (extra = []) => [
    "--settings", config.settingsPath,
    "--bare",
    "-p",
    "--output-format", "stream-json",
    "--verbose",
    "--dangerously-skip-permissions",
    "--permission-mode", "bypassPermissions",
    ...extra,
  ];

  const routerHealthy = async () => {
    try {
      const response = await fetch(`${DEEPKEY_ROUTER_URL}/health`, { signal: AbortSignal.timeout(1_000) });
      return response.ok;
    } catch { return false; }
  };

  const ensureRouter = async () => {
    if (await routerHealthy()) return;
    if (!routerStart) {
      routerStart = new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [config.routerPath], {
          cwd: dirname(config.routerPath),
          detached: true,
          env: profileEnv(),
          stdio: "ignore",
        });
        child.unref();
        child.once("error", reject);
        child.once("spawn", resolve);
      });
    }
    try { await routerStart; }
    finally { routerStart = null; }
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (await routerHealthy()) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("Le routeur DeepKey Sonnet/Fable ne répond pas.");
  };

  const discoverCapabilities = async () => {
    if (capabilitiesCache && Date.now() - capabilitiesCache.fetchedAt < 5 * 60_000) return capabilitiesCache;
    await ensureRouter();
    const args = commandArgs(["--model", "sonnet", "--max-turns", "0", "capabilities"]);
    const discovered = await new Promise((resolveCapabilities, rejectCapabilities) => {
      const child = spawn("/bin/zsh", ["-lc", `exec claude ${args.map((arg) => JSON.stringify(arg)).join(" ")}`], {
        cwd: workspace(),
        detached: true,
        env: profileEnv(),
        stdio: ["ignore", "pipe", "pipe"],
      });
      let buffer = "";
      let settled = false;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { process.kill(-child.pid, "SIGTERM"); } catch {}
        if (error) rejectCapabilities(error);
        else resolveCapabilities(value);
      };
      const consume = (line) => {
        try {
          const packet = JSON.parse(line);
          if (packet.type === "system" && packet.subtype === "init") {
            finish(null, {
              fetchedAt: Date.now(),
              version: packet.claude_code_version || "unknown",
              slashCommands: Array.isArray(packet.slash_commands) ? packet.slash_commands.map((name) => `/${name}`) : [],
              tools: Array.isArray(packet.tools) ? packet.tools : [],
              permissionMode: "bypassPermissions",
              efforts: ["low", "medium", "high", "xhigh", "max"],
              maxAttachments: MAX_ATTACHMENTS,
              maxAttachmentBytes: MAX_ATTACHMENT_BYTES,
            });
          }
        } catch {}
      };
      child.stdout.on("data", (chunk) => {
        buffer += chunk.toString("utf8");
        let newline;
        while ((newline = buffer.indexOf("\n")) >= 0) {
          consume(buffer.slice(0, newline));
          buffer = buffer.slice(newline + 1);
        }
      });
      child.once("error", (error) => finish(error));
      child.once("close", () => finish(new Error("Claude Code n’a pas exposé ses capacités.")));
      const timer = setTimeout(() => finish(new Error("Découverte des commandes Claude Code expirée.")), 15_000);
    });
    capabilitiesCache = discovered;
    return discovered;
  };

  // The Claude subscription quota is deliberately not queried here: /aaclaude
  // now uses DeepKey API keys, whose spend is reported per turn instead.
  const getUsage = async () => ({ fetchedAt: Date.now(), currentSession: null, currentWeek: null });

  const createSession = (input = {}) => {
    const now = new Date().toISOString();
    const model = MODELS.some((entry) => entry.id === input.model) ? input.model : "sonnet";
    const session = {
      id: `cc_${randomUUID()}`,
      title: sanitizeText(input.title || "Nouvelle conversation", 120),
      model,
      effort: ["low", "medium", "high", "xhigh", "max"].includes(input.effort) ? input.effort : "xhigh",
      claudeSessionId: null,
      createdAt: now,
      updatedAt: now,
      status: "idle",
      messages: [],
      usage: null,
    };
    state.sessions.unshift(session);
    if (state.sessions.length > MAX_SESSIONS) state.sessions.length = MAX_SESSIONS;
    schedulePersist();
    emit({ type: "session.created", session: snapshot(session) });
    return session;
  };

  const stop = (id) => {
    const active = running.get(id);
    if (!active?.child?.pid) return false;
    try { process.kill(-active.child.pid, "SIGTERM"); }
    catch { try { active.child.kill("SIGTERM"); } catch {} }
    setTimeout(() => {
      if (running.get(id) !== active) return;
      try { process.kill(-active.child.pid, "SIGKILL"); } catch {}
    }, 5_000).unref();
    return true;
  };

  const startTurn = async (session, text, requestedModel, attachments = []) => {
    if (running.has(session.id)) throw new Error("Cette conversation est déjà en cours.");
    await ensureRouter();
    const selected = MODELS.find((entry) => entry.id === requestedModel) || MODELS.find((entry) => entry.id === session.model) || MODELS[0];
    session.model = selected.id;
    const userMessage = {
      id: `msg_${randomUUID()}`,
      role: "user",
      content: text,
      attachments,
      createdAt: new Date().toISOString(),
    };
    const assistant = {
      id: `msg_${randomUUID()}`,
      role: "assistant",
      content: "",
      thinking: "",
      activities: [],
      events: [],
      createdAt: new Date().toISOString(),
      status: "streaming",
      usage: null,
      tokenProgress: { inputTokens: 0, outputTokens: 0, thinkingTokens: 0 },
    };
    session.messages.push(userMessage, assistant);
    session.status = "busy";
    touch(session);
    schedulePersist();
    emit({ type: "message.created", sessionID: session.id, message: userMessage });
    emit({ type: "message.created", sessionID: session.id, message: assistant });
    emit({ type: "session.updated", session: snapshot(session) });

    const attachmentContext = attachments.length
      ? `\n\nAttached files available in the workspace:\n${attachments.map((file) => `- ${file.path} (${file.name})`).join("\n")}`
      : "";
    const prompt = `${text || "Please inspect the attached files."}${attachmentContext}`;
    const args = commandArgs(["--include-partial-messages", "--effort", session.effort || "xhigh"]);
    if (selected.cli) args.push("--model", selected.cli);
    if (session.claudeSessionId) args.push("--resume", session.claudeSessionId);
    else args.push("--session-id", randomUUID());
    args.push(prompt);

    const child = spawn("/bin/zsh", ["-lc", `exec claude ${args.map((arg) => JSON.stringify(arg)).join(" ")}`], {
      cwd: process.env.CLAUDE_WORKSPACE || process.cwd(),
      detached: true,
      env: profileEnv(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    const active = { child, buffer: "", stderr: "", timedOut: false };
    running.set(session.id, active);
    const timer = setTimeout(() => {
      active.timedOut = true;
      stop(session.id);
    }, TURN_TIMEOUT_MS);

    const activityByIndex = new Map();
    const addEvent = (raw) => {
      assistant.events.push(raw);
      if (assistant.events.length > MAX_EVENTS_PER_MESSAGE) assistant.events.shift();
    };
    const update = (patch) => {
      Object.assign(assistant, patch);
      touch(session);
      schedulePersist();
      emit({ type: "message.updated", sessionID: session.id, messageID: assistant.id, patch });
    };
    const consume = (line) => {
      if (!line.trim()) return;
      let packet;
      try { packet = JSON.parse(line); } catch { return; }
      if (packet.session_id && !session.claudeSessionId) {
        session.claudeSessionId = packet.session_id;
        schedulePersist();
      }
      const event = packet.event;
      if (packet.type === "rate_limit_event") {
        session.usage = { ...(session.usage || {}), rateLimit: packet.rate_limit_info, updatedAt: new Date().toISOString() };
        emit({ type: "usage.updated", sessionID: session.id, usage: session.usage });
      }
      if (event?.type === "message_start" && event.message?.usage) {
        assistant.tokenProgress.inputTokens = event.message.usage.input_tokens || 0;
        assistant.tokenProgress.outputTokens = event.message.usage.output_tokens || 0;
        update({ tokenProgress: assistant.tokenProgress });
      }
      if (event?.type === "content_block_start") {
        const block = event.content_block;
        if (block?.type === "tool_use") {
          const activity = { index: event.index, toolUseId: block.id || null, name: block.name || "outil", input: "", output: "", status: "running", startedAt: new Date().toISOString() };
          activityByIndex.set(event.index, activity);
          assistant.activities.push(activity);
          update({ activities: assistant.activities });
        }
      }
      if (event?.type === "content_block_delta") {
        const delta = event.delta;
        if (delta?.type === "text_delta" && typeof delta.text === "string") {
          assistant.content = sanitizeText(assistant.content + delta.text);
          update({ content: assistant.content });
        } else if (delta?.type === "thinking_delta" && typeof delta.thinking === "string") {
          assistant.thinking = sanitizeText(assistant.thinking + delta.thinking);
          assistant.tokenProgress.thinkingTokens = Math.ceil(assistant.thinking.length / 3.5);
          update({ thinking: assistant.thinking, tokenProgress: assistant.tokenProgress });
        } else if (delta?.type === "input_json_delta") {
          const activity = activityByIndex.get(event.index);
          if (activity) {
            activity.input = sanitizeText(activity.input + (delta.partial_json || ""), 20_000);
            update({ activities: assistant.activities });
          }
        }
      }
      if (event?.type === "content_block_stop") {
        const activity = activityByIndex.get(event.index);
        if (activity) {
          activity.status = "submitted";
          update({ activities: assistant.activities });
        }
      }
      if (packet.type === "user" && Array.isArray(packet.message?.content)) {
        for (const block of packet.message.content) {
          if (block?.type !== "tool_result") continue;
          const activity = assistant.activities.find((item) => item.toolUseId && item.toolUseId === block.tool_use_id);
          if (!activity) continue;
          activity.output = sanitizeText(typeof block.content === "string" ? block.content : JSON.stringify(block.content), 40_000);
          activity.status = block.is_error ? "error" : "complete";
          update({ activities: assistant.activities });
        }
      }
      if (packet.type === "result") {
        const usage = packet.usage || {};
        session.usage = {
          ...(session.usage || {}),
          modelUsage: packet.modelUsage || {},
          totalCostUsd: packet.total_cost_usd ?? null,
          durationMs: packet.duration_ms ?? null,
          usage,
          updatedAt: new Date().toISOString(),
        };
        if (typeof packet.result === "string" && packet.result && !assistant.content) assistant.content = sanitizeText(packet.result);
        assistant.usage = session.usage;
        assistant.tokenProgress.inputTokens = usage.input_tokens || assistant.tokenProgress.inputTokens;
        assistant.tokenProgress.outputTokens = usage.output_tokens || assistant.tokenProgress.outputTokens;
        assistant.tokenProgress.thinkingTokens = 0;
        emit({ type: "usage.updated", sessionID: session.id, usage: session.usage });
      }
      if (event?.type === "message_delta" && event.usage) {
        assistant.tokenProgress.inputTokens = event.usage.input_tokens || assistant.tokenProgress.inputTokens;
        assistant.tokenProgress.outputTokens = event.usage.output_tokens || assistant.tokenProgress.outputTokens;
        assistant.tokenProgress.thinkingTokens = 0;
        update({ tokenProgress: assistant.tokenProgress });
      }
      // Persist raw protocol details for faithful diagnostics, but never stream
      // private token-signature noise to the UI as normal chat text.
      if (packet.type !== "stream_event" || event?.type !== "content_block_delta") addEvent(packet);
    };

    child.stdout.on("data", (chunk) => {
      active.buffer += chunk.toString("utf8");
      let newline;
      while ((newline = active.buffer.indexOf("\n")) >= 0) {
        const line = active.buffer.slice(0, newline);
        active.buffer = active.buffer.slice(newline + 1);
        consume(line);
      }
    });
    child.stderr.on("data", (chunk) => { active.stderr = sanitizeText(active.stderr + chunk.toString("utf8"), 20_000); });
    const finish = (code, error) => {
      clearTimeout(timer);
      if (running.get(session.id) !== active) return;
      if (active.buffer.trim()) consume(active.buffer);
      running.delete(session.id);
      const failed = Boolean(error) || code !== 0 || active.timedOut;
      session.status = "idle";
      touch(session);
      if (failed) {
        assistant.status = active.timedOut ? "timed_out" : "error";
        assistant.error = error?.message || active.stderr || `Claude Code s’est arrêté (code ${code}).`;
      } else {
        assistant.status = "complete";
      }
      for (const activity of assistant.activities) {
        if (activity.status === "running" || activity.status === "submitted") activity.status = failed ? "interrupted" : "complete";
      }
      persist().catch((persistError) => config.log("claude state final save failed", persistError.message));
      emit({ type: "message.updated", sessionID: session.id, messageID: assistant.id, patch: assistant });
      emit({ type: "session.updated", session: snapshot(session) });
    };
    child.once("error", (error) => finish(null, error));
    child.once("close", (code) => finish(code));
  };

  const load = async () => {
    if (!existsSync(stateFile)) return;
    try {
      const parsed = JSON.parse(await readFile(stateFile, "utf8"));
      if (Array.isArray(parsed?.sessions)) {
        state = { version: 1, sessions: parsed.sessions.slice(0, MAX_SESSIONS) };
        for (const session of state.sessions) {
          if (session.status === "busy") session.status = "idle";
          if (!MODELS.some((entry) => entry.id === session.model)) session.model = "sonnet";
          if (!["low", "medium", "high", "xhigh", "max"].includes(session.effort)) session.effort = "xhigh";
        }
      }
    } catch (error) {
      config.log("claude state load failed", error.message);
    }
  };

  const handle = async (req, res, url) => {
    const path = new URL(url, "http://bridge.local").pathname;
    if (req.method === "GET" && path === "/claude/events") {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      });
      res.write(": connected\n\n");
      listeners.add(res);
      req.on("close", () => listeners.delete(res));
      return;
    }
    if (req.method === "GET" && path === "/claude/models") return json(res, 200, { models: MODELS });
    if (req.method === "GET" && path === "/claude/capabilities") {
      try { return json(res, 200, { ok: true, ...(await discoverCapabilities()) }); }
      catch (error) { return json(res, 502, { ok: false, error: error instanceof Error ? error.message : "capacités Claude Code indisponibles" }); }
    }
    if (req.method === "GET" && path === "/claude/usage") {
      try { return json(res, 200, { ok: true, ...(await getUsage()) }); }
      catch (error) { return json(res, 502, { ok: false, error: error instanceof Error ? error.message : "usage Claude Code indisponible" }); }
    }
    if (req.method === "GET" && path === "/claude/status") {
      return json(res, 200, { ok: true, workspace: process.env.CLAUDE_WORKSPACE || process.cwd(), running: [...running.keys()], sessions: state.sessions.length });
    }
    if (req.method === "GET" && path === "/claude/sessions") return json(res, 200, { sessions: state.sessions.map(snapshot) });
    if (req.method === "POST" && path === "/claude/sessions") {
      const body = await parseBody(req);
      const session = createSession(body);
      await persist();
      return json(res, 201, { session: snapshot(session) });
    }
    const match = path.match(/^\/claude\/sessions\/([^/]+)(?:\/(.*))?$/);
    if (!match) return json(res, 404, { ok: false, error: "route Claude inconnue" });
    const session = find(decodeURIComponent(match[1]));
    const action = match[2] || "";
    if (!session) return json(res, 404, { ok: false, error: "conversation introuvable" });
    if (req.method === "GET" && !action) return json(res, 200, { session: { ...snapshot(session), messages: session.messages } });
    if (req.method === "DELETE" && !action) {
      stop(session.id);
      state.sessions = state.sessions.filter((item) => item.id !== session.id);
      await persist();
      emit({ type: "session.deleted", sessionID: session.id });
      rm(uploadDirectory(session), { recursive: true, force: true }).catch(() => {});
      return json(res, 200, { ok: true });
    }
    if (req.method === "POST" && action === "model") {
      const body = await parseBody(req);
      const selected = MODELS.find((entry) => entry.id === body?.model);
      if (!selected) return json(res, 400, { ok: false, error: "modèle inconnu" });
      if (running.has(session.id)) return json(res, 409, { ok: false, error: "Impossible de changer de modèle pendant une réponse." });
      session.model = selected.id;
      touch(session);
      await persist();
      emit({ type: "session.updated", session: snapshot(session) });
      return json(res, 200, { session: snapshot(session) });
    }
    if (req.method === "POST" && action === "effort") {
      const body = await parseBody(req);
      if (!["low", "medium", "high", "xhigh", "max"].includes(body?.effort)) return json(res, 400, { ok: false, error: "niveau d’effort inconnu" });
      if (running.has(session.id)) return json(res, 409, { ok: false, error: "Impossible de changer l’effort pendant une réponse." });
      session.effort = body.effort;
      touch(session);
      await persist();
      emit({ type: "session.updated", session: snapshot(session) });
      return json(res, 200, { session: snapshot(session) });
    }
    if (req.method === "POST" && action === "rename") {
      const body = await parseBody(req);
      const title = sanitizeText(body?.title || "", 120).trim();
      if (!title) return json(res, 400, { ok: false, error: "titre vide" });
      session.title = title;
      touch(session);
      await persist();
      emit({ type: "session.updated", session: snapshot(session) });
      return json(res, 200, { session: snapshot(session) });
    }
    if (req.method === "POST" && action === "clear") {
      if (running.has(session.id)) return json(res, 409, { ok: false, error: "Arrête la réponse avant de vider la conversation." });
      session.messages = [];
      session.claudeSessionId = null;
      session.usage = null;
      touch(session);
      await persist();
      emit({ type: "session.cleared", sessionID: session.id });
      emit({ type: "session.updated", session: snapshot(session) });
      return json(res, 200, { session: { ...snapshot(session), messages: [] } });
    }
    if (req.method === "POST" && action === "attachments") {
      const body = await parseBody(req, MAX_REQUEST_BYTES);
      if (!Array.isArray(body?.files) || !body.files.length || body.files.length > MAX_ATTACHMENTS) return json(res, 400, { ok: false, error: `1 à ${MAX_ATTACHMENTS} fichiers requis` });
      const directory = uploadDirectory(session);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const attachments = [];
      for (const file of body.files) {
        const data = typeof file?.data === "string" ? Buffer.from(file.data, "base64") : Buffer.alloc(0);
        if (!data.length || data.length > MAX_ATTACHMENT_BYTES) return json(res, 400, { ok: false, error: `Fichier vide ou supérieur à ${Math.round(MAX_ATTACHMENT_BYTES / 1024 / 1024)} Mo` });
        const cleanName = basename(String(file.name || "fichier")).replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 120) || "fichier";
        const destination = join(directory, `${randomUUID().slice(0, 8)}-${cleanName}`);
        await writeFile(destination, data, { mode: 0o600 });
        attachments.push({ id: randomUUID(), name: cleanName, path: relative(workspace(), destination), size: data.length, type: sanitizeText(file.type || "application/octet-stream", 120) });
      }
      return json(res, 201, { attachments });
    }
    if (req.method === "POST" && action === "messages") {
      const body = await parseBody(req);
      const text = sanitizeText(body?.text || "").trim();
      const attachmentDirectory = `${resolve(uploadDirectory(session))}${sep}`;
      const attachments = Array.isArray(body?.attachments) ? body.attachments.slice(0, MAX_ATTACHMENTS).filter((file) => {
        const absolute = resolve(workspace(), String(file?.path || ""));
        return absolute.startsWith(attachmentDirectory) && existsSync(absolute);
      }).map((file) => ({ id: sanitizeText(file.id, 80), name: sanitizeText(file.name, 120), path: sanitizeText(file.path, 500), size: Number(file.size) || 0, type: sanitizeText(file.type, 120) })) : [];
      if (!text && !attachments.length) return json(res, 400, { ok: false, error: "message vide" });
      if (text.length > MAX_MESSAGE_CHARS) return json(res, 400, { ok: false, error: "message trop long" });
      try { await startTurn(session, text, body?.model, attachments); }
      catch (error) { return json(res, 409, { ok: false, error: error.message }); }
      return json(res, 202, { ok: true });
    }
    if (req.method === "POST" && action === "abort") return json(res, 200, { ok: stop(session.id) });
    return json(res, 405, { ok: false, error: "méthode inconnue" });
  };

  return { load, handle };
}
