"use client";

import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  CircleStop,
  Copy,
  Clock3,
  Code2,
  Folder,
  LoaderCircle,
  MessageSquarePlus,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Paperclip,
  Plus,
  Search,
  Send,
  Sparkles,
  SquareTerminal,
  Terminal,
  Wrench,
  FileText,
  Gauge,
  Trash2,
  X,
} from "lucide-react";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

type Model = { id: string; label: string };
type Usage = { totalCostUsd?: number | null; durationMs?: number | null; modelUsage?: Record<string, { inputTokens?: number; outputTokens?: number; costUSD?: number }> };
type Attachment = { id: string; name: string; path: string; size: number; type: string };
type Activity = { name: string; input: string; output?: string; status: string };
type TokenProgress = { inputTokens: number; outputTokens: number; thinkingTokens: number };
type Message = { id: string; role: "user" | "assistant"; content: string; attachments?: Attachment[]; thinking?: string; activities?: Activity[]; createdAt: string; status?: string; error?: string; usage?: Usage | null; tokenProgress?: TokenProgress };
type Session = { id: string; title: string; model: string; effort?: string; status: "idle" | "busy"; updatedAt: string; usage?: Usage | null; messages?: Message[] };
type QueuedFollowup = { id: string; text: string; attachments: Attachment[] };
type StreamEvent = { type: string; session?: Session; sessionID?: string; message?: Message; messageID?: string; patch?: Partial<Message>; usage?: Usage };
type Capabilities = { version: string; slashCommands: string[]; tools: string[]; permissionMode: string; efforts: string[]; maxAttachments: number; maxAttachmentBytes: number };

const api = async <T,>(path: string, init?: RequestInit): Promise<T> => {
  const res = await fetch(`/api/aaclaude/${path}`, { ...init, headers: { "content-type": "application/json", ...(init?.headers || {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Erreur ${res.status}`);
  return body as T;
};

const formatCost = (value?: number | null) => typeof value === "number" ? `$${value.toFixed(value < 0.01 ? 4 : 2)}` : "—";
const displayModel = (model: Model | undefined, fallback: string) => (model?.label || fallback).replace(" · DeepKey", "");
const formatTime = (value: string) => new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit" }).format(new Date(value));
const sessionDate = (value: string) => new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short" }).format(new Date(value));
const commandDescriptions: Record<string, string> = {
  "/agents": "Gérer les agents en arrière-plan",
  "/batch": "Orchestrer une modification en parallèle",
  "/clear": "Vider la conversation et son contexte",
  "/compact": "Compacter le contexte de la conversation",
  "/config": "Afficher ou modifier la configuration",
  "/context": "Inspecter l’utilisation de la fenêtre de contexte",
  "/debug": "Diagnostiquer un problème dans le projet",
  "/doctor": "Vérifier l’installation Claude Code",
  "/effort": "Changer le niveau de raisonnement",
  "/help": "Afficher les commandes disponibles",
  "/init": "Créer les instructions CLAUDE.md du projet",
  "/loop": "Répéter une tâche à intervalle régulier",
  "/mcp": "Afficher les serveurs MCP",
  "/model": "Changer de modèle pour cette conversation",
  "/reload-skills": "Recharger les skills disponibles",
  "/rename": "Renommer cette conversation",
  "/review": "Réviser les changements de code",
  "/security-review": "Analyser la sécurité des changements",
  "/simplify": "Simplifier et améliorer le code modifié",
  "/usage": "Afficher l’utilisation et le coût",
};

const fileToBase64 = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result || "").split(",")[1] || "");
  reader.onerror = () => reject(reader.error || new Error("Lecture du fichier impossible"));
  reader.readAsDataURL(file);
});

const nextFollowupId = () => `fu_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
// Le bridge Mac renvoie ce message précis (409) quand un tour Claude est déjà en cours pour la conversation.
const isBusyError = (message: string) => /d[ée]j[aà] en cours/i.test(message) || /already in progress|already running/i.test(message);

function Markdown({ children }: { children: string }) {
  return <ReactMarkdown remarkPlugins={[remarkGfm]} components={{
    p: ({ children: content }) => <p className="mb-3 last:mb-0">{content}</p>,
    h1: ({ children: content }) => <h1 className="mb-3 mt-5 text-xl font-semibold first:mt-0">{content}</h1>,
    h2: ({ children: content }) => <h2 className="mb-2 mt-5 text-lg font-semibold first:mt-0">{content}</h2>,
    h3: ({ children: content }) => <h3 className="mb-2 mt-4 font-semibold first:mt-0">{content}</h3>,
    ul: ({ children: content }) => <ul className="mb-3 list-disc space-y-1 pl-5">{content}</ul>,
    ol: ({ children: content }) => <ol className="mb-3 list-decimal space-y-1 pl-5">{content}</ol>,
    blockquote: ({ children: content }) => <blockquote className="my-3 border-l-2 border-white/20 pl-4 text-[#b8b8b8]">{content}</blockquote>,
    a: ({ children: content, href }) => <a href={href} target="_blank" rel="noreferrer" className="text-sky-300 underline decoration-sky-300/40 underline-offset-2">{content}</a>,
    code: ({ children: content, className }) => className
      ? <code className={`${className} block overflow-x-auto rounded-lg border border-white/10 bg-[#090909] p-3 font-mono text-[12px] leading-5 text-[#e5e5e5]`}>{content}</code>
      : <code className="rounded bg-white/8 px-1.5 py-0.5 font-mono text-[12px] text-[#e9e9e9]">{content}</code>,
    pre: ({ children: content }) => <pre className="my-3 overflow-x-auto">{content}</pre>,
    table: ({ children: content }) => <div className="my-3 overflow-x-auto"><table className="w-full border-collapse text-sm">{content}</table></div>,
    th: ({ children: content }) => <th className="border border-white/10 bg-white/5 px-3 py-2 text-left font-medium">{content}</th>,
    td: ({ children: content }) => <td className="border border-white/10 px-3 py-2">{content}</td>,
  }}>{children}</ReactMarkdown>;
}

function ToolCard({ activity }: { activity: Activity }) {
  const isRunning = activity.status === "running" || activity.status === "pending";
  return <div className="overflow-hidden rounded-lg border border-white/10 bg-[#151515] shadow-[0_1px_0_rgba(255,255,255,0.03)]">
    <div className="flex items-center gap-2 border-b border-white/8 px-3 py-2 text-xs">
      <span className={`h-1.5 w-1.5 rounded-full ${isRunning ? "animate-pulse bg-amber-400" : "bg-emerald-400"}`} />
      <Wrench className="h-3.5 w-3.5 text-[#d5d5d5]" />
      <span className="font-semibold text-[#eeeeee]">{activity.name}</span>
      <span className="ml-auto text-[10px] uppercase tracking-[0.12em] text-[#777]">{isRunning ? "Running" : activity.status || "Done"}</span>
    </div>
    {activity.input && <div className="grid grid-cols-[32px_minmax(0,1fr)] gap-2 px-3 py-2.5 font-mono text-[11px] leading-5">
      <span className="pt-0.5 text-[#777]">IN</span>
      <pre className="overflow-x-auto whitespace-pre-wrap break-words text-[#e3e3e3]">{activity.input}</pre>
    </div>}
    {activity.output && <div className="grid max-h-80 grid-cols-[32px_minmax(0,1fr)] gap-2 overflow-y-auto border-t border-white/8 px-3 py-2.5 font-mono text-[11px] leading-5">
      <span className="pt-0.5 text-[#777]">OUT</span>
      <pre className="overflow-x-auto whitespace-pre-wrap break-words text-[#bdbdbd]">{activity.output}</pre>
    </div>}
  </div>;
}

function DelayedThinkingIndicator() {
  const [showLabel, setShowLabel] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setShowLabel(true), 1_600);
    return () => window.clearTimeout(timer);
  }, []);
  return <div className="flex h-7 items-center gap-2.5 text-xs text-[#858585]" role="status" aria-live="polite">
    <span className="inline-block h-4 w-1.5 animate-pulse bg-[#a6a6a6]" />
    <span className={`transition-opacity duration-300 ${showLabel ? "opacity-100" : "opacity-0"}`}>Att je réfléchis mon negro…</span>
  </div>;
}

function AssistantTurn({ message }: { message: Message }) {
  const thought = message.thinking?.trim();
  const activities = message.activities || [];
  const hasVisibleProgress = Boolean(thought || activities.length || message.content);
  const progress = message.tokenProgress;
  const isThinking = message.status === "streaming" && progress && progress.thinkingTokens > 0;
  const totalOutputTokens = progress ? progress.outputTokens + progress.thinkingTokens : 0;

  return <article className="group max-w-4xl">
    {message.status === "streaming" && !hasVisibleProgress && <DelayedThinkingIndicator />}
    {thought && <details className="group mb-4 text-sm" open={message.status === "streaming"}>
      <summary className="flex cursor-pointer list-none items-center gap-3 text-[#999] marker:hidden">
        <ChevronRight className="h-3.5 w-3.5 transition-transform group-open:rotate-90" />
        <span className="h-1.5 w-1.5 rounded-full bg-[#a9a9a9]" />
        <span>Thought</span>
        {isThinking && progress && (
          <span className="flex items-center gap-2 rounded-md border border-amber-400/20 bg-amber-400/10 px-2 py-0.5 font-mono text-[10px] text-amber-300">
            <Gauge className="h-3 w-3 animate-pulse" />
            <span>{progress.thinkingTokens.toLocaleString()} tokens</span>
          </span>
        )}
        {!isThinking && message.status === "streaming" && <span className="text-xs text-[#666]">en cours…</span>}
      </summary>
      <p className="ml-7 mt-2 max-w-3xl whitespace-pre-wrap text-[13px] leading-6 text-[#adadad]">{thought}</p>
    </details>}
    {activities.length > 0 && <div className="mb-5 space-y-3 pl-0 md:pl-7">{activities.map((activity, index) => <ToolCard key={`${activity.name}-${index}`} activity={activity} />)}</div>}
    {(message.content || message.error || (message.status === "streaming" && hasVisibleProgress)) && <div className="pl-0 md:pl-7">
      <div className="text-[15px] leading-7 text-[#f1f1f1]"><Markdown>{message.content}</Markdown>{message.status === "streaming" && <span className="ml-1 inline-block h-4 w-1.5 animate-pulse bg-[#f5f5f5] align-middle" />}</div>
      {message.error && <p className="mt-3 rounded-md border border-red-400/20 bg-red-400/10 px-3 py-2 text-sm text-red-200">{message.error}</p>}
      {progress && (progress.inputTokens > 0 || totalOutputTokens > 0) && (
        <div className="mt-3 flex items-center gap-3 text-[10px] text-[#777]">
          <span className="flex items-center gap-1.5">
            <span className="text-[#999]">Input:</span>
            <span className="font-mono text-[#aaa]">{progress.inputTokens.toLocaleString()}</span>
          </span>
          <span>·</span>
          <span className="flex items-center gap-1.5">
            <span className="text-[#999]">Output:</span>
            <span className={`font-mono ${isThinking ? "text-amber-300" : "text-[#aaa]"}`}>{totalOutputTokens.toLocaleString()}</span>
          </span>
        </div>
      )}
    </div>}
  </article>;
}

export function AaClaudeClient() {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [models, setModels] = useState<Model[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mobileView, setMobileView] = useState<"list" | "chat">("list");
  const [newModel, setNewModel] = useState("sonnet");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [query, setQuery] = useState("");
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [commandIndex, setCommandIndex] = useState(0);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [followupQueue, setFollowupQueue] = useState<Record<string, QueuedFollowup[]>>({});
  const flushingRef = useRef<Set<string>>(new Set());
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const active = useMemo(() => sessions.find((session) => session.id === activeId) || null, [sessions, activeId]);
  const queuedFollowups = active ? followupQueue[active.id] || [] : [];
  const filteredSessions = useMemo(() => sessions.filter((session) => session.title.toLowerCase().includes(query.toLowerCase())), [query, sessions]);
  const lastMessageContent = active?.messages?.at(-1)?.content;
  const commandQuery = draft.startsWith("/") ? draft.slice(1).split(/\s/, 1)[0].toLowerCase() : "";
  const commandOptions = useMemo(() => (capabilities?.slashCommands || []).filter((command) => command.toLowerCase().includes(commandQuery)), [capabilities?.slashCommands, commandQuery]);
  const showCommands = Boolean(active && commandOpen && commandOptions.length);

  const loadSession = useCallback(async (id: string) => {
    const data = await api<{ session: Session }>(`sessions/${id}`);
    setSessions((current) => current.map((session) => session.id === id ? data.session : session));
  }, []);
  const refreshSessions = useCallback(async () => {
    const data = await api<{ sessions: Session[] }>("sessions");
    setSessions((current) => data.sessions.map((session) => ({ ...session, messages: current.find((item) => item.id === session.id)?.messages })));
    setActiveId((current) => current && data.sessions.some((session) => session.id === current) ? current : (data.sessions[0]?.id || null));
  }, []);

  useEffect(() => {
    // Synchronisation initiale avec le bridge : les mises à jour se font après les réponses réseau.
    Promise.all([refreshSessions(), api<{ models: Model[] }>("models")])
      .then(([, modelData]) => setModels(modelData.models))
      .catch((cause: Error) => setError(cause.message))
      .finally(() => setLoading(false));
    api<Capabilities>("capabilities").then(setCapabilities).catch(() => undefined);
  }, [refreshSessions]);
  useEffect(() => {
    // La session est une ressource externe : son contenu est chargé à chaque sélection.
    if (activeId) loadSession(activeId).catch((cause: Error) => setError(cause.message));
  }, [activeId, loadSession]);
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth" }); }, [active?.messages?.length, lastMessageContent]);

  useEffect(() => {
    const stream = new EventSource("/api/aaclaude/events");
    stream.onmessage = (raw) => {
      const event = JSON.parse(raw.data) as StreamEvent;
      if ((event.type === "session.created" || event.type === "session.updated") && event.session) {
        const incoming = event.session;
        setSessions((current) => [{ ...current.find((session) => session.id === incoming.id), ...incoming }, ...current.filter((session) => session.id !== incoming.id)]);
      } else if (event.type === "session.deleted" && event.sessionID) {
        setSessions((current) => current.filter((session) => session.id !== event.sessionID));
        setFollowupQueue((current) => {
          if (!(event.sessionID as string in current)) return current;
          const rest = { ...current };
          delete rest[event.sessionID as string];
          return rest;
        });
      } else if (event.type === "message.created" && event.sessionID && event.message) {
        setSessions((current) => current.map((session) => session.id !== event.sessionID ? session : { ...session, messages: [...(session.messages || []), event.message!] }));
      } else if (event.type === "message.updated" && event.sessionID && event.messageID) {
        setSessions((current) => current.map((session) => session.id !== event.sessionID ? session : { ...session, messages: (session.messages || []).map((message) => message.id === event.messageID ? { ...message, ...event.patch } : message) }));
      } else if (event.type === "usage.updated" && event.sessionID) {
        setSessions((current) => current.map((session) => session.id === event.sessionID ? { ...session, usage: event.usage } : session));
      } else if (event.type === "session.cleared" && event.sessionID) {
        setSessions((current) => current.map((session) => session.id === event.sessionID ? { ...session, messages: [], usage: null } : session));
      }
    };
    return () => stream.close();
  }, []);

  const create = async () => {
    try {
      const { session } = await api<{ session: Session }>("sessions", { method: "POST", body: JSON.stringify({ title: "Nouvelle conversation", model: newModel }) });
      setSessions((current) => [session, ...current]);
      setActiveId(session.id);
      setMobileView("chat");
      setAttachments([]);
      setError(null);
      window.setTimeout(() => inputRef.current?.focus(), 100);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Impossible de créer la conversation"); }
  };
  const runLocalCommand = async (text: string) => {
    if (!active) return false;
    const [command, ...args] = text.split(/\s+/);
    if (command === "/clear") {
      await api(`sessions/${active.id}/clear`, { method: "POST", body: "{}" });
      setSessions((current) => current.map((session) => session.id === active.id ? { ...session, messages: [], usage: null } : session));
      return true;
    }
    if (command === "/rename") {
      const title = args.join(" ").trim();
      if (!title) throw new Error("Utilise /rename Nouveau titre");
      const { session } = await api<{ session: Session }>(`sessions/${active.id}/rename`, { method: "POST", body: JSON.stringify({ title }) });
      setSessions((current) => current.map((item) => item.id === active.id ? { ...item, ...session } : item));
      return true;
    }
    if (command === "/model") {
      const model = args[0]?.toLowerCase();
      if (!models.some((item) => item.id === model)) throw new Error("Utilise /model sonnet ou /model fable");
      await setModel(model);
      return true;
    }
    if (command === "/effort") {
      const effort = args[0]?.toLowerCase();
      if (!capabilities?.efforts.includes(effort)) throw new Error(`Utilise /effort ${capabilities?.efforts.join(" | ")}`);
      await setEffort(effort);
      return true;
    }
    if (command === "/help") {
      setCommandOpen(true);
      setDraft("/");
      return true;
    }
    return false;
  };
  // Tente d’envoyer immédiatement le message au bridge. Si Claude répond encore à un
  // tour précédent, le bridge renvoie 409 "déjà en cours" : plutôt que de perdre le
  // texte, on le mémorise dans la file d’attente de la conversation pour ne jamais
  // silencieusement l’avaler.
  const submitFollowup = useCallback(async (sessionId: string, model: string, text: string, followupAttachments: Attachment[]) => {
    try {
      await api(`sessions/${sessionId}/messages`, { method: "POST", body: JSON.stringify({ text, model, attachments: followupAttachments }) });
      return true;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Envoi impossible";
      if (isBusyError(message)) {
        setFollowupQueue((current) => ({ ...current, [sessionId]: [...(current[sessionId] || []), { id: nextFollowupId(), text, attachments: followupAttachments }] }));
        return false;
      }
      throw cause;
    }
  }, []);
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!active || (!draft.trim() && !attachments.length) || uploading) return;
    const text = draft.trim();
    setError(null);
    try {
      if (text.startsWith("/") && await runLocalCommand(text)) { setDraft(""); setCommandOpen(false); return; }
      const outgoingAttachments = attachments;
      const sessionId = active.id;
      const model = active.model;
      setDraft("");
      setAttachments([]);
      setCommandOpen(false);
      await submitFollowup(sessionId, model, text, outgoingAttachments);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Envoi impossible"); }
  };
  const removeQueuedFollowup = (sessionId: string, id: string) => {
    setFollowupQueue((current) => ({ ...current, [sessionId]: (current[sessionId] || []).filter((item) => item.id !== id) }));
  };
  // Dès qu’une conversation redevient "idle" (le tour Claude précédent est terminé),
  // on envoie automatiquement le prochain message en attente. C’est ce qui garantit
  // qu’un followup tapé pendant que Claude répond finit toujours par partir, au lieu
  // de rester bloqué sur l’erreur "conversation déjà en cours".
  useEffect(() => {
    for (const session of sessions) {
      const queue = followupQueue[session.id];
      if (!queue?.length) continue;
      if (session.status !== "idle") continue;
      if (flushingRef.current.has(session.id)) continue;
      flushingRef.current.add(session.id);
      const [head, ...rest] = queue;
      setFollowupQueue((current) => ({ ...current, [session.id]: rest }));
      api(`sessions/${session.id}/messages`, { method: "POST", body: JSON.stringify({ text: head.text, model: session.model, attachments: head.attachments }) })
        .catch((cause) => {
          const message = cause instanceof Error ? cause.message : "Envoi impossible";
          if (isBusyError(message)) {
            // Un nouveau tour a démarré entre notre lecture du statut et l’envoi : on remet
            // le message en tête de file pour retenter dès le prochain retour à idle.
            setFollowupQueue((current) => ({ ...current, [session.id]: [head, ...(current[session.id] || [])] }));
          } else {
            setError(message);
          }
        })
        .finally(() => { flushingRef.current.delete(session.id); });
    }
  }, [sessions, followupQueue]);
  const stop = async () => { if (active) await api(`sessions/${active.id}/abort`, { method: "POST" }); };
  const setModel = async (model: string) => {
    if (!active) return;
    const previous = active.model;
    setSessions((current) => current.map((item) => item.id === active.id ? { ...item, model } : item));
    try {
      const { session } = await api<{ session: Session }>(`sessions/${active.id}/model`, { method: "POST", body: JSON.stringify({ model }) });
      setSessions((current) => current.map((item) => item.id === active.id ? { ...item, ...session } : item));
    } catch (cause) {
      setSessions((current) => current.map((item) => item.id === active.id ? { ...item, model: previous } : item));
      setError(cause instanceof Error ? cause.message : "Impossible de changer de modèle");
    }
  };
  const setEffort = async (effort: string) => {
    if (!active) return;
    const previous = active.effort || "xhigh";
    setSessions((current) => current.map((item) => item.id === active.id ? { ...item, effort } : item));
    try {
      const { session } = await api<{ session: Session }>(`sessions/${active.id}/effort`, { method: "POST", body: JSON.stringify({ effort }) });
      setSessions((current) => current.map((item) => item.id === active.id ? { ...item, ...session } : item));
    } catch (cause) {
      setSessions((current) => current.map((item) => item.id === active.id ? { ...item, effort: previous } : item));
      throw cause;
    }
  };
  const uploadFiles = async (files: FileList | null) => {
    if (!active || !files?.length) return;
    const available = Math.max(0, (capabilities?.maxAttachments || 5) - attachments.length);
    const selected = Array.from(files).slice(0, available);
    if (!selected.length) return;
    const maxBytes = capabilities?.maxAttachmentBytes || 10 * 1024 * 1024;
    if (selected.some((file) => file.size > maxBytes)) { setError(`Chaque fichier doit faire moins de ${Math.round(maxBytes / 1024 / 1024)} Mo.`); return; }
    setUploading(true);
    setError(null);
    try {
      const payload = await Promise.all(selected.map(async (file) => ({ name: file.name, size: file.size, type: file.type, data: await fileToBase64(file) })));
      const result = await api<{ attachments: Attachment[] }>(`sessions/${active.id}/attachments`, { method: "POST", body: JSON.stringify({ files: payload }) });
      setAttachments((current) => [...current, ...result.attachments]);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Import impossible"); }
    finally { setUploading(false); if (fileInputRef.current) fileInputRef.current.value = ""; }
  };
  const chooseCommand = (command: string) => {
    const noArgument = ["/clear", "/context", "/usage", "/doctor", "/init", "/reload-skills"];
    setDraft(noArgument.includes(command) ? command : `${command} `);
    setCommandOpen(false);
    setCommandIndex(0);
    window.setTimeout(() => inputRef.current?.focus(), 0);
  };
  const renameSession = async () => {
    if (!active) return;
    const title = window.prompt("Nouveau nom de la conversation", active.title)?.trim();
    if (!title) return;
    try { await runLocalCommand(`/rename ${title}`); } catch (cause) { setError(cause instanceof Error ? cause.message : "Renommage impossible"); }
    setOptionsOpen(false);
  };
  const clearSession = async () => {
    if (!active || !window.confirm("Vider cette conversation et repartir avec un contexte neuf ?")) return;
    try { await runLocalCommand("/clear"); setAttachments([]); } catch (cause) { setError(cause instanceof Error ? cause.message : "Impossible de vider la conversation"); }
    setOptionsOpen(false);
  };
  const deleteSession = async () => {
    if (!active || !window.confirm("Supprimer définitivement cette conversation ?")) return;
    try { await api(`sessions/${active.id}`, { method: "DELETE" }); setSessions((current) => current.filter((item) => item.id !== active.id)); setActiveId(null); setMobileView("list"); } catch (cause) { setError(cause instanceof Error ? cause.message : "Suppression impossible"); }
    setOptionsOpen(false);
  };
  const selectSession = (id: string) => { setActiveId(id); setAttachments([]); setCommandOpen(false); setMobileView("chat"); };

  if (loading) return <div className="flex min-h-[65vh] items-center justify-center gap-2 text-muted-foreground"><LoaderCircle className="h-5 w-5 animate-spin" />Connexion sécurisée à Claude Code…</div>;
  if (error && !sessions.length) return <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-6 text-sm text-destructive">{error}</div>;

  return <div className="-mx-4 -my-8 flex h-[calc(100dvh-3.5rem)] min-h-0 overflow-hidden bg-[#0d0d0d] text-[#efefef] shadow-2xl md:-mx-8 md:-my-10 md:h-[calc(100dvh-0.25rem)]">
    <aside className={`${mobileView === "chat" ? "hidden" : "flex"} ${sidebarOpen ? "md:w-[290px]" : "md:w-[58px]"} min-w-0 shrink-0 flex-col border-r border-white/8 bg-[#141414] transition-[width] duration-200 md:flex`}>
      <div className="flex h-14 items-center gap-2 border-b border-white/8 px-3">
        <button onClick={() => setSidebarOpen((value) => !value)} className="hidden rounded-md p-2 text-[#a8a8a8] transition hover:bg-white/8 hover:text-white md:block" title={sidebarOpen ? "Réduire le panneau" : "Ouvrir le panneau"}>{sidebarOpen ? <PanelLeftClose className="h-4 w-4" /> : <PanelLeftOpen className="h-4 w-4" />}</button>
        {sidebarOpen && <><div className="flex h-7 w-7 items-center justify-center rounded-md bg-[#f0eee6] text-[#151515]"><Sparkles className="h-4 w-4" /></div><span className="truncate text-sm font-semibold tracking-tight">Claude Code</span><span className="ml-auto rounded border border-white/10 px-1.5 py-0.5 font-mono text-[9px] text-[#999]">BYOK</span></>}
        {!sidebarOpen && <div className="mx-auto flex h-7 w-7 items-center justify-center rounded-md bg-[#f0eee6] text-[#151515]"><Sparkles className="h-4 w-4" /></div>}
      </div>
      {sidebarOpen ? <>
        <div className="space-y-3 p-3">
          <div className="relative"><Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-[#777]" /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Rechercher" className="h-9 w-full rounded-md border border-white/8 bg-[#202020] pl-9 pr-8 text-xs text-white outline-none placeholder:text-[#777] focus:border-white/25" />{query && <button onClick={() => setQuery("")} className="absolute right-2 top-2 rounded p-0.5 text-[#777] hover:text-white"><X className="h-3.5 w-3.5" /></button>}</div>
          <div className="grid grid-cols-2 gap-1 rounded-md border border-white/8 bg-[#1a1a1a] p-1">{models.map((model) => <button key={model.id} type="button" onClick={() => setNewModel(model.id)} className={`flex items-center justify-center gap-1 rounded px-1 py-1.5 text-[10px] font-medium transition ${newModel === model.id ? "bg-[#343434] text-white shadow-sm" : "text-[#8f8f8f] hover:text-[#ddd]"}`}>{newModel === model.id && <Check className="h-3 w-3" />}{displayModel(model, model.id)}</button>)}</div>
          <button onClick={create} className="flex h-10 w-full items-center justify-center gap-2 rounded-md bg-[#efede5] text-xs font-semibold text-[#181818] transition hover:bg-white"><MessageSquarePlus className="h-3.5 w-3.5" />Nouvelle conversation</button>
        </div>
        <div className="flex items-center justify-between px-4 pb-2 pt-1"><span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[#777]">Conversations</span><span className="font-mono text-[10px] text-[#666]">{filteredSessions.length}</span></div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">{filteredSessions.length ? filteredSessions.map((session) => {
          const model = models.find((item) => item.id === session.model);
          const selected = session.id === activeId;
          return <button key={session.id} onClick={() => selectSession(session.id)} className={`mb-1.5 w-full rounded-md border px-3 py-2.5 text-left transition ${selected ? "border-white/12 bg-[#292929] shadow-sm" : "border-transparent hover:bg-white/5"}`}>
            <div className="flex items-center gap-2"><span className={`h-1.5 w-1.5 shrink-0 rounded-full ${session.status === "busy" ? "animate-pulse bg-amber-400" : "bg-[#777]"}`} /><span className="truncate text-xs font-medium text-[#e7e7e7]">{session.title || "Nouvelle conversation"}</span></div>
            <div className="mt-1.5 flex items-center gap-2 pl-3.5 text-[10px] text-[#858585]"><span className="truncate">{displayModel(model, session.model)}</span><span>·</span><span>{sessionDate(session.updatedAt)}</span></div>
          </button>;
        }) : <div className="px-4 py-10 text-center text-xs leading-5 text-[#777]">Aucune conversation trouvée.</div>}</div>
        <div className="border-t border-white/8 p-3"><div className="flex items-center gap-2 rounded-md px-2 py-1.5 text-[10px] text-[#8f8f8f]"><Folder className="h-3.5 w-3.5" /><span className="truncate font-mono">agence-main</span><span className="ml-auto h-1.5 w-1.5 rounded-full bg-emerald-400" /></div></div>
      </> : <div className="flex flex-1 flex-col items-center gap-4 py-3"><button onClick={create} className="rounded-md p-2 text-[#aaa] hover:bg-white/8 hover:text-white" title="Nouvelle conversation"><Plus className="h-4 w-4" /></button><div className="h-px w-6 bg-white/10" /><button onClick={() => setSidebarOpen(true)} className="rounded-md p-2 text-[#aaa] hover:bg-white/8 hover:text-white" title="Rechercher"><Search className="h-4 w-4" /></button></div>}
    </aside>

    <section className={`${mobileView === "list" ? "hidden" : "flex"} min-w-0 flex-1 flex-col bg-[#101010] md:flex`}>
      {active ? <>
        <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-white/8 px-3 md:px-5">
          <div className="flex min-w-0 items-center gap-2.5"><button onClick={() => setMobileView("list")} className="rounded-md p-2 text-[#aaa] hover:bg-white/8 hover:text-white md:hidden" aria-label="Conversations"><ArrowLeft className="h-4 w-4" /></button><SquareTerminal className="hidden h-4 w-4 text-[#cfcfcf] md:block" /><div className="min-w-0"><h1 className="truncate text-sm font-semibold text-[#ededed]">{active.title}</h1><p className="hidden text-[10px] text-[#777] md:block">{active.status === "busy" ? "Claude travaille sur agence-main" : "agence-main · iMac connecté"}</p></div></div>
          <div className="flex shrink-0 items-center gap-1.5">
            <div className="relative"><select value={active.model} onChange={(event) => setModel(event.target.value)} disabled={active.status === "busy"} aria-label="Changer de modèle" className="appearance-none rounded-md border border-white/10 bg-[#1c1c1c] py-1.5 pl-2.5 pr-7 text-[11px] font-medium text-[#e7e7e7] outline-none hover:bg-[#272727] disabled:opacity-50">{models.map((model) => <option key={model.id} value={model.id}>{displayModel(model, model.id)}</option>)}</select><ChevronDown className="pointer-events-none absolute right-2 top-2 h-3.5 w-3.5 text-[#8c8c8c]" /></div>
            <div className="relative hidden sm:block"><select value={active.effort || "xhigh"} onChange={(event) => setEffort(event.target.value).catch((cause) => setError(cause instanceof Error ? cause.message : "Effort indisponible"))} disabled={active.status === "busy"} aria-label="Niveau d’effort" className="appearance-none rounded-md border border-white/10 bg-[#1c1c1c] py-1.5 pl-2.5 pr-7 text-[11px] text-[#c9c9c9] outline-none hover:bg-[#272727] disabled:opacity-50">{(capabilities?.efforts || ["xhigh"]).map((effort) => <option key={effort} value={effort}>{effort}</option>)}</select><Gauge className="pointer-events-none absolute right-2 top-2 h-3.5 w-3.5 text-[#777]" /></div>
            <div className="relative"><button onClick={() => setOptionsOpen((value) => !value)} className="rounded-md p-2 text-[#999] hover:bg-white/8 hover:text-white" title="Options"><MoreHorizontal className="h-4 w-4" /></button>{optionsOpen && <div className="absolute right-0 top-10 z-50 w-52 overflow-hidden rounded-lg border border-white/12 bg-[#222] p-1.5 text-xs shadow-2xl"><button onClick={renameSession} className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[#ddd] hover:bg-white/8"><Copy className="h-3.5 w-3.5" />Renommer</button><button onClick={clearSession} className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[#ddd] hover:bg-white/8"><X className="h-3.5 w-3.5" />Vider le contexte</button><button onClick={deleteSession} className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-red-300 hover:bg-red-400/10"><Trash2 className="h-3.5 w-3.5" />Supprimer</button><div className="mt-1 border-t border-white/8 px-2.5 py-2 font-mono text-[9px] text-[#777]">Claude Code {capabilities?.version || "…"}</div></div>}</div>
            {active.status === "busy" && <button onClick={stop} className="flex items-center gap-1.5 rounded-md bg-[#ed4f78] px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-[#f36287]" title="Arrêter"><CircleStop className="h-3.5 w-3.5" />Stop</button>}
          </div>
        </header>
        <main className="min-h-0 flex-1 overflow-y-auto"><div className="mx-auto w-full max-w-4xl px-4 py-7 md:px-8 md:py-9">{(active.messages || []).length ? <div className="space-y-8">{(active.messages || []).map((message) => message.role === "user" ? <article key={message.id} className="ml-auto max-w-3xl"><div className="rounded-lg border border-white/10 bg-[#1b1b1b] px-3.5 py-2.5 text-sm leading-6 text-[#f1f1f1] shadow-sm">{message.content && <div className="whitespace-pre-wrap">{message.content}</div>}{message.attachments?.length ? <div className={`${message.content ? "mt-3" : ""} flex flex-wrap gap-2`}>{message.attachments.map((file) => <span key={file.id} className="flex items-center gap-1.5 rounded-md border border-white/10 bg-[#111] px-2 py-1 font-mono text-[10px] text-[#aaa]"><FileText className="h-3 w-3" />{file.name}</span>)}</div> : null}</div><div className="mt-1 flex justify-end gap-1.5 pr-1 text-[10px] text-[#666]"><span>Vous</span><span>·</span><span>{formatTime(message.createdAt)}</span></div></article> : <AssistantTurn key={message.id} message={message} />)}<div ref={endRef} /></div> : <div className="flex min-h-[45vh] flex-col items-center justify-center text-center"><div className="mb-5 flex h-12 w-12 items-center justify-center rounded-xl border border-white/10 bg-[#191919] text-[#e9e7df]"><Sparkles className="h-5 w-5" /></div><h2 className="text-base font-semibold">Prêt à travailler</h2><p className="mt-2 max-w-sm text-sm leading-6 text-[#888]">Décris ce que tu veux faire dans <span className="font-mono text-[#b6b6b6]">agence-main</span>. Claude peut lire, modifier et tester le projet.</p></div>}</div></main>
        <footer className="shrink-0 border-t border-white/8 bg-[#101010] px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 md:px-6 md:pb-4">
          <div className="relative mx-auto max-w-4xl">
            {showCommands && <div className="absolute bottom-[calc(100%+8px)] left-0 right-0 z-40 max-h-[min(420px,55vh)] overflow-y-auto rounded-xl border border-white/12 bg-[#202020] p-1.5 shadow-[0_20px_60px_rgba(0,0,0,0.55)]">{commandOptions.map((command, index) => <button key={command} type="button" onMouseDown={(event) => { event.preventDefault(); chooseCommand(command); }} onMouseEnter={() => setCommandIndex(index)} className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left ${index === commandIndex ? "bg-white/10" : "hover:bg-white/7"}`}><span className="w-36 shrink-0 font-mono text-xs font-semibold text-[#f0f0f0]">{command}</span><span className="truncate text-xs text-[#999]">{commandDescriptions[command] || "Commande ou skill fourni par Claude Code"}</span></button>)}</div>}
            {error && <div className="mb-2 flex items-center justify-between rounded-md border border-red-400/20 bg-red-400/10 px-3 py-2 text-xs text-red-200"><span>{error}</span><button onClick={() => setError(null)}><X className="h-3.5 w-3.5" /></button></div>}
            {queuedFollowups.length > 0 && <div className="mb-2 space-y-1.5">{queuedFollowups.map((item, index) => <div key={item.id} className="flex items-center gap-2 rounded-md border border-amber-400/20 bg-amber-400/10 px-3 py-2 text-xs text-amber-200"><Clock3 className="h-3.5 w-3.5 shrink-0" /><span className="min-w-0 flex-1 truncate">{index === 0 ? "Envoi dès que Claude a fini · " : "En attente · "}{item.text || `${item.attachments.length} fichier(s)`}</span><button type="button" onClick={() => removeQueuedFollowup(active.id, item.id)} className="shrink-0 text-amber-200/70 hover:text-white" aria-label="Retirer ce message de la file"><X className="h-3.5 w-3.5" /></button></div>)}</div>}
            <form onSubmit={send} className="rounded-xl border border-white/12 bg-[#1a1a1a] shadow-[0_10px_35px_rgba(0,0,0,0.25)] focus-within:border-white/25">
              <input ref={fileInputRef} type="file" multiple className="hidden" onChange={(event) => uploadFiles(event.target.files)} />
              {attachments.length > 0 && <div className="flex flex-wrap gap-2 border-b border-white/8 px-3 pt-3 pb-2">{attachments.map((file) => <span key={file.id} className="flex max-w-full items-center gap-1.5 rounded-md border border-white/10 bg-[#111] px-2 py-1.5 font-mono text-[10px] text-[#bbb]"><FileText className="h-3 w-3 shrink-0" /><span className="truncate">{file.name}</span><button type="button" onClick={() => setAttachments((current) => current.filter((item) => item.id !== file.id))} className="ml-1 text-[#777] hover:text-white" aria-label={`Retirer ${file.name}`}><X className="h-3 w-3" /></button></span>)}</div>}
              <textarea ref={inputRef} value={draft} onChange={(event) => { setDraft(event.target.value); setCommandOpen(event.target.value.startsWith("/")); setCommandIndex(0); }} onKeyDown={(event) => {
                if (showCommands && event.key === "ArrowDown") { event.preventDefault(); setCommandIndex((index) => (index + 1) % commandOptions.length); return; }
                if (showCommands && event.key === "ArrowUp") { event.preventDefault(); setCommandIndex((index) => (index - 1 + commandOptions.length) % commandOptions.length); return; }
                if (showCommands && event.key === "Escape") { event.preventDefault(); setCommandOpen(false); return; }
                if (showCommands && event.key === "Enter" && !event.shiftKey) { event.preventDefault(); chooseCommand(commandOptions[commandIndex]); return; }
                if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); }
              }} placeholder="Message Claude Code…  / pour les commandes" rows={2} className="min-h-[64px] w-full resize-none bg-transparent px-3.5 pt-3 text-sm leading-6 text-[#f2f2f2] outline-none placeholder:text-[#777]" />
              <div className="flex items-center justify-between gap-2 px-2.5 pb-2.5"><div className="flex min-w-0 items-center gap-1"><button type="button" onClick={() => { setDraft((current) => current.startsWith("/") ? current : "/"); setCommandOpen(true); setCommandIndex(0); inputRef.current?.focus(); }} className={`rounded-md p-1.5 hover:bg-white/8 hover:text-white ${commandOpen ? "bg-white/8 text-white" : "text-[#aaa]"}`} title="Commandes Claude Code"><Plus className="h-4 w-4" /></button><button type="button" onClick={() => fileInputRef.current?.click()} disabled={uploading || attachments.length >= (capabilities?.maxAttachments || 5)} className="rounded-md p-1.5 text-[#aaa] hover:bg-white/8 hover:text-white disabled:opacity-40" title="Joindre des fichiers">{uploading ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Paperclip className="h-3.5 w-3.5" />}</button><span className="ml-1 hidden items-center gap-1.5 rounded-md border border-white/8 bg-[#202020] px-2 py-1 text-[10px] text-[#bbb] sm:flex"><Terminal className="h-3 w-3" />{capabilities?.tools.join(" · ") || "Outils"}</span></div><div className="flex items-center gap-2"><span className="hidden items-center gap-1.5 text-[10px] text-[#989898] sm:flex"><Check className="h-3 w-3 text-emerald-400" />Bypass permissions</span><button disabled={(!draft.trim() && !attachments.length) || uploading} className="flex h-8 w-8 items-center justify-center rounded-md bg-[#ef4f78] text-white transition hover:bg-[#f46589] disabled:cursor-not-allowed disabled:bg-[#4b2a33] disabled:text-[#a57581]" title="Envoyer"><Send className="h-3.5 w-3.5" /></button></div></div>
            </form>
            <div className="mt-2 flex items-center justify-between px-1 text-[10px] text-[#666]"><span className="flex items-center gap-1.5"><Clock3 className="h-3 w-3" />{active.usage?.durationMs ? `${Math.round(active.usage.durationMs / 1000)}s` : "Prêt"}</span><span>Claude Code {capabilities?.version || "…"} · DeepKey · {formatCost(active.usage?.totalCostUsd)}</span></div>
          </div>
        </footer>
      </> : <div className="flex flex-1 flex-col items-center justify-center px-6 text-center"><Code2 className="mb-4 h-8 w-8 text-[#777]" /><h1 className="text-sm font-semibold text-[#e7e7e7]">Choisis une conversation</h1><p className="mt-2 text-sm text-[#777]">Ou démarre une nouvelle tâche avec Sonnet ou Fable.</p><button onClick={create} className="mt-5 rounded-md bg-[#efede5] px-3 py-2 text-xs font-semibold text-[#171717]">Nouvelle conversation</button></div>}
    </section>
  </div>;
}
