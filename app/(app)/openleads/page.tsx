import Image from "next/image";
import { ExternalLink } from "lucide-react";

export const metadata = {
  title: "LaHaut Agent — Interface",
};

const DEFAULT_OPENLEADS_URL = "https://lahautagent.lahautagency.fr";
const MARKETING_HOSTS = new Set(["lahautagency.fr", "www.lahautagency.fr"]);

function resolveOpenLeadsUrl() {
  const configuredUrl = process.env.NEXT_PUBLIC_OPENLEADS_URL?.trim();
  if (!configuredUrl) {
    return DEFAULT_OPENLEADS_URL;
  }

  try {
    const url = new URL(configuredUrl);
    if (MARKETING_HOSTS.has(url.hostname)) {
      return DEFAULT_OPENLEADS_URL;
    }
    return url.toString().replace(/\/$/, "");
  } catch {
    return DEFAULT_OPENLEADS_URL;
  }
}

export default function OpenLeadsPage() {
  const openLeadsUrl = resolveOpenLeadsUrl();

  return (
    <div className="animate-fade-in -mx-4 -mt-8 flex h-[calc(100vh-56px)] flex-col sm:-mx-6 sm:-mt-10 md:-mx-8 md:-mt-10 xl:-mx-10">
      {/* Thin branded top bar */}
      <div className="flex shrink-0 items-center justify-between border-b border-border bg-card px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <Image
            src="/lahaut-agent-logo.png"
            alt="LaHaut Agent"
            width={28}
            height={28}
            className="h-7 w-7 rounded-sm object-contain"
            priority
          />
          <div className="flex items-baseline gap-2">
            <span className="font-display text-sm font-semibold text-foreground">
              LaHaut Agent
            </span>
            <span className="hidden text-[10px] font-medium uppercase tracking-widest text-muted-foreground sm:inline">
              Interface avancée
            </span>
          </div>
        </div>

        {openLeadsUrl && (
          <a
            href={openLeadsUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded border border-border px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground"
          >
            <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.5} />
            Plein écran
          </a>
        )}
      </div>

      {/* Content */}
      {!openLeadsUrl ? (
        <div className="flex flex-1 items-center justify-center">
          <div className="flex max-w-md flex-col items-center gap-4 text-center px-6">
            <Image
              src="/lahaut-agent-logo.png"
              alt="LaHaut Agent"
              width={56}
              height={56}
              className="h-14 w-14 rounded-lg object-contain opacity-60"
            />
            <div>
              <h2 className="font-display text-lg font-semibold text-foreground">
                Interface non configurée
              </h2>
              <p className="mt-2 text-sm text-muted-foreground">
                Ajoute{" "}
                <code className="font-mono text-xs text-foreground">
                  NEXT_PUBLIC_OPENLEADS_URL
                </code>{" "}
                dans le <code className="font-mono text-xs text-foreground">.env.local</code> du VPS.
              </p>
              <pre className="mt-4 rounded border border-border bg-muted/30 p-3 text-left text-xs text-foreground">
                NEXT_PUBLIC_OPENLEADS_URL=https://lahautagent.lahautagency.fr
              </pre>
            </div>
          </div>
        </div>
      ) : (
        <iframe
          src={openLeadsUrl}
          title="LaHaut Agent — Interface OpenCode"
          className="flex-1 border-0 bg-background"
          allow="clipboard-read; clipboard-write"
        />
      )}
    </div>
  );
}
