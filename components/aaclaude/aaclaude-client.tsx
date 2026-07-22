"use client";

import { ArrowLeft, ChevronDown, CircleStop, LoaderCircle, MessageSquarePlus, Send, Terminal, Wrench } from "lucide-react";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";

type Model = { id: string; label: string };
type Usage = { totalCostUsd?: number | null; durationMs?: number | null; rateLimit?: { utilization?: number; resetsAt?: number; resets_at?: number }; modelUsage?: Record<string, { inputTokens?: number; outputTokens?: number; costUSD?: number }> };
type AccountQuota = { utilization: number; resetsAt: number | null; resetLabel: string };
type AccountUsage = { fetchedAt: number; currentSession: AccountQuota | null; currentWeek: AccountQuota | null };
type Message = { id: string; role: "user" | "assistant"; content: string; thinking?: string; activities?: Array<{ name: string; input: string; status: string }>; createdAt: string; status?: string; error?: string; usage?: Usage | null };
type Session = { id: string; title: string; model: string; status: "idle" | "busy"; updatedAt: string; usage?: Usage | null; messages?: Message[] };

const api = async <T,>(path: string, init?: RequestInit): Promise<T> => {
  const res = await fetch(`/api/aaclaude/${path}`, { ...init, headers: { "content-type": "application/json", ...(init?.headers || {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Erreur ${res.status}`);
  return body as T;
};

function formatCost(value?: number | null) {
  return typeof value === "number" ? `$${value.toFixed(value < 0.01 ? 4 : 2)}` : "—";
}

function formatQuotaReset(quota: AccountQuota | null | undefined, now: number) {
  const resetAt = quota?.resetsAt;
  if (!quota) return "—";
  if (typeof resetAt !== "number" || !Number.isFinite(resetAt)) return quota.resetLabel || "—";
  const resetMs = resetAt * 1_000;
  const remaining = Math.max(0, resetMs - now);
  const totalMinutes = Math.ceil(remaining / 60_000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  const countdown = remaining <= 0 ? "maintenant" : [days && `${days} j`, hours && `${hours} h`, (!days || !hours) && `${minutes} min`].filter(Boolean).join(" ");
  const date = new Intl.DateTimeFormat("fr-FR", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(resetMs);
  return `${countdown} · ${date}`;
}

export function AaClaudeClient() {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [models, setModels] = useState<Model[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [accountUsage, setAccountUsage] = useState<AccountUsage | null>(null);
  const [mobileView, setMobileView] = useState<"list" | "chat">("list");
  const endRef = useRef<HTMLDivElement>(null);
  const active = useMemo(() => sessions.find((session) => session.id === activeId) || null, [sessions, activeId]);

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
    Promise.all([refreshSessions(), api<{ models: Model[] }>("models")])
      .then(([, modelData]) => setModels(modelData.models))
      .catch((cause) => setError(cause.message))
      .finally(() => setLoading(false));
  }, [refreshSessions]);
  useEffect(() => {
    const refreshUsage = () => api<AccountUsage>("usage").then(setAccountUsage).catch(() => undefined);
    void refreshUsage();
    const timer = window.setInterval(refreshUsage, 60_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => { if (activeId) loadSession(activeId).catch((cause) => setError(cause.message)); }, [activeId, loadSession]);
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth" }); }, [active?.messages?.length, active?.messages?.at(-1)?.content]);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const stream = new EventSource("/api/aaclaude/events");
    stream.onmessage = (raw) => {
      const event = JSON.parse(raw.data) as any;
      if (event.type === "session.created" || event.type === "session.updated") {
        const incoming = event.session as Session;
        setSessions((current) => {
          const prior = current.find((session) => session.id === incoming.id);
          return [ { ...prior, ...incoming }, ...current.filter((session) => session.id !== incoming.id) ];
        });
        return;
      }
      if (event.type === "session.deleted") {
        setSessions((current) => current.filter((session) => session.id !== event.sessionID));
        return;
      }
      if (event.type === "message.created") {
        setSessions((current) => current.map((session) => session.id !== event.sessionID ? session : { ...session, messages: [...(session.messages || []), event.message] }));
        return;
      }
      if (event.type === "message.updated") {
        setSessions((current) => current.map((session) => session.id !== event.sessionID ? session : {
          ...session,
          messages: (session.messages || []).map((message) => message.id === event.messageID ? { ...message, ...event.patch } : message),
        }));
      }
      if (event.type === "usage.updated") setSessions((current) => current.map((session) => session.id === event.sessionID ? { ...session, usage: event.usage } : session));
    };
    stream.onerror = () => { /* EventSource reconnects itself */ };
    return () => stream.close();
  }, []);

  const create = async () => {
    try {
      const { session } = await api<{ session: Session }>("sessions", { method: "POST", body: JSON.stringify({ title: "Nouvelle conversation", model: "default" }) });
      setSessions((current) => [session, ...current]);
      setActiveId(session.id);
      setMobileView("chat");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Impossible de créer la conversation"); }
  };
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!active || !draft.trim() || active.status === "busy") return;
    const text = draft.trim();
    setDraft("");
    try { await api(`sessions/${active.id}/messages`, { method: "POST", body: JSON.stringify({ text, model: active.model }) }); }
    catch (cause) { setDraft(text); setError(cause instanceof Error ? cause.message : "Envoi impossible"); }
  };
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

  if (loading) return <div className="flex min-h-[65vh] items-center justify-center text-muted-foreground"><LoaderCircle className="mr-2 h-5 w-5 animate-spin" />Connexion au Mac…</div>;
  if (error && !sessions.length) return <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-6 text-sm text-destructive">{error}</div>;

  return <div className="flex h-[calc(100dvh-7rem)] min-h-[560px] overflow-hidden rounded-xl border border-border bg-card shadow-sm md:h-[calc(100dvh-7rem)]">
    <aside className={`${mobileView === "chat" ? "hidden" : "flex"} w-full shrink-0 flex-col border-r border-border bg-secondary/30 md:flex md:w-72`}>
      <div className="border-b border-border p-3"><button onClick={create} className="flex w-full items-center justify-center gap-2 rounded-lg bg-foreground px-3 py-2.5 text-sm font-medium text-background hover:opacity-90"><MessageSquarePlus className="h-4 w-4" />Nouvelle conversation</button></div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">{sessions.map((session) => <button key={session.id} onClick={() => { setActiveId(session.id); setMobileView("chat"); }} className={`mb-1 w-full rounded-lg px-3 py-3 text-left text-sm transition-colors ${session.id === activeId ? "bg-card shadow-sm ring-1 ring-border" : "hover:bg-card/70"}`}><div className="flex items-center gap-2"><span className={`h-2 w-2 rounded-full ${session.status === "busy" ? "animate-pulse bg-amber-500" : "bg-emerald-500"}`} /><span className="truncate font-medium">{session.title || "Nouvelle conversation"}</span></div><p className="mt-1 truncate text-xs text-muted-foreground">{session.model} · {new Date(session.updatedAt).toLocaleDateString("fr-FR")}</p></button>)}</div>
    </aside>
    <section className={`${mobileView === "list" ? "hidden" : "flex"} min-w-0 flex-1 flex-col md:flex`}>
      {active ? <>
        <header className="flex items-center justify-between gap-2 border-b border-border px-3 py-3 md:px-5"><div className="flex min-w-0 items-center gap-2 md:gap-3"><button onClick={() => setMobileView("list")} className="rounded-md p-1.5 hover:bg-secondary md:hidden" title="Retour"><ArrowLeft className="h-4 w-4" /></button><Terminal className="hidden h-5 w-5 shrink-0 text-blue md:block" /><div className="min-w-0"><h1 className="truncate font-medium">{active.title}</h1><p className="hidden truncate text-xs text-muted-foreground md:block">Claude Code sur l’iMac · agence-main</p></div></div><div className="flex shrink-0 items-center gap-2"><label className="relative"><select value={active.model} onChange={(event) => setModel(event.target.value)} disabled={active.status === "busy"} className="appearance-none rounded-md border border-border bg-card py-1.5 pl-2 pr-7 text-xs"><>{models.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}</></select><ChevronDown className="pointer-events-none absolute right-1 top-2 h-3.5 w-3.5" /></label>{active.status === "busy" && <button onClick={stop} className="rounded-md border border-destructive/40 p-1.5 text-destructive" title="Arrêter"><CircleStop className="h-4 w-4" /></button>}</div></header>
        <main className="min-h-0 flex-1 overflow-y-auto px-3 py-4 md:px-5 md:py-6"><div className="mx-auto max-w-4xl space-y-6">{(active.messages || []).map((message) => <article key={message.id} className={message.role === "user" ? "ml-auto max-w-[90%] rounded-2xl rounded-br-sm bg-secondary px-4 py-3 md:max-w-[85%]" : "max-w-[96%] md:max-w-[92%]"}><div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{message.role === "user" ? "Vous" : "Claude"}</div>{message.thinking && <details className="mb-3 rounded-md border border-border bg-secondary/50 px-3 py-2 text-xs text-muted-foreground"><summary className="cursor-pointer">Raisonnement</summary><p className="mt-2 whitespace-pre-wrap">{message.thinking}</p></details>}{message.activities?.map((activity, index) => <details key={index} className="mb-2 rounded-md border border-border px-3 py-2 text-xs"><summary className="flex cursor-pointer items-center gap-2"><Wrench className="h-3.5 w-3.5" />{activity.name} · {activity.status}</summary><pre className="mt-2 overflow-auto whitespace-pre-wrap text-muted-foreground">{activity.input}</pre></details>)}<div className="whitespace-pre-wrap text-sm leading-6">{message.content}{message.status === "streaming" && <span className="ml-1 inline-block h-4 w-1 animate-pulse bg-foreground align-middle" />}</div>{message.error && <p className="mt-2 text-sm text-destructive">{message.error}</p>}</article>)}<div ref={endRef} /></div></main>
        <footer className="border-t border-border p-3 md:p-4"><div className="mx-auto max-w-4xl">{error && <p className="mb-2 text-xs text-destructive">{error}</p>}<form onSubmit={send} className="flex gap-2"><textarea value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} disabled={active.status === "busy"} placeholder="Demande à Claude…" rows={2} className="min-h-12 flex-1 resize-none rounded-lg border border-border bg-card px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-blue/30" /><button disabled={!draft.trim() || active.status === "busy"} className="rounded-lg bg-foreground px-4 text-background disabled:opacity-40" title="Envoyer"><Send className="h-4 w-4" /></button></form><div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground"><span>Coût : {formatCost(active.usage?.totalCostUsd)}</span><span>Durée : {active.usage?.durationMs ? `${Math.round(active.usage.durationMs / 1000)} s` : "—"}</span><span title="Quota officiel Claude Code sur une fenêtre glissante de 5 heures">5 h : {accountUsage?.currentSession ? `${Math.round(accountUsage.currentSession.utilization * 100)}%` : "—"}</span><span title="Compte à rebours basé sur la réponse officielle /usage de Claude Code">Reset : {formatQuotaReset(accountUsage?.currentSession, now)}</span>{accountUsage?.currentWeek && <span>Semaine : {Math.round(accountUsage.currentWeek.utilization * 100)}%</span>}</div></div></footer>
      </> : <div className="flex flex-1 flex-col items-center justify-center text-center"><Terminal className="mb-3 h-8 w-8 text-muted-foreground" /><h1 className="font-medium">Claude Code sur l’iMac</h1><p className="mt-1 text-sm text-muted-foreground">Crée une conversation pour commencer.</p></div>}
    </section>
  </div>;
}
