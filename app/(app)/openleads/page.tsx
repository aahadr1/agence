import { PageHeader } from "@/components/ui/page-header";
import { Panel } from "@/components/ui/panel";
import { ExternalLink, SquareTerminal } from "lucide-react";

export default function OpenLeadsPage() {
  const openLeadsUrl = process.env.NEXT_PUBLIC_OPENLEADS_URL;

  return (
    <div className="animate-fade-in">
      <PageHeader
        eyebrow="OpenLeads"
        title="OpenLeads Agent"
        description="Interface agent basée sur OpenCode/OpenClaude. Le backend original reste inchangé pour cette première intégration."
      />

      {!openLeadsUrl ? (
        <Panel padding="lg" className="rounded-sm">
          <div className="flex max-w-2xl items-start gap-4">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center border border-border">
              <SquareTerminal className="h-5 w-5 text-muted-foreground" strokeWidth={1.5} />
            </div>
            <div>
              <h2 className="text-base font-semibold text-foreground">
                Configure l&apos;URL de l&apos;interface OpenLeads
              </h2>
              <p className="mt-2 text-sm leading-6 text-muted-foreground">
                Ajoute <code className="font-mono text-foreground">NEXT_PUBLIC_OPENLEADS_URL</code> dans
                l&apos;environnement du site, par exemple l&apos;URL où tourne l&apos;interface OpenCode/OpenClaude sur le VPS.
              </p>
              <pre className="mt-4 overflow-x-auto border border-border bg-muted/30 p-4 text-xs text-foreground">
                NEXT_PUBLIC_OPENLEADS_URL=https://openleads.lahaut.agency
              </pre>
            </div>
          </div>
        </Panel>
      ) : (
        <div className="space-y-4">
          <div className="flex justify-end">
            <a
              href={openLeadsUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-2 border border-border px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-muted"
            >
              <ExternalLink className="h-4 w-4" strokeWidth={1.5} />
              Open in new tab
            </a>
          </div>

          <div className="h-[calc(100vh-13rem)] min-h-[640px] overflow-hidden border border-border bg-card">
            <iframe
              src={openLeadsUrl}
              title="OpenLeads interface"
              className="h-full w-full"
              allow="clipboard-read; clipboard-write"
            />
          </div>
        </div>
      )}
    </div>
  );
}
