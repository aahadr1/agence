import { tool } from "../shim";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { guardedExecute } from "./_shared";
import { gateway } from "./_gateway";

const S = (o: unknown) => JSON.stringify(o, null, 2);

// Racine servie statiquement par nginx (location ^~ /artifacts/, alias direct
// — voir nginx-lahautagent.conf.tpl). Volontairement HORS de /opt/lahaut-ui :
// ce dossier-là est réécrit à chaque déploiement de l'UI (deploy.sh), ce qui a
// détruit 32 documents le 2026-07-12 sans backup ni inventaire. Ce chemin-ci
// n'est touché par AUCUN script de déploiement.
const ROOT = "/opt/lahaut-artifacts";

const EXT: Record<string, string> = {
  html: "html",
  svg: "svg",
  markdown: "md",
  code: "txt",
  csv: "csv",
  text: "txt",
};

const DIACRITICS = new RegExp(String.fromCharCode(0x5b) + "\\u0300-\\u036f" + String.fromCharCode(0x5d), "g");

function slugify(s: string): string {
  return (
    s
      .normalize("NFD")
      .replace(DIACRITICS, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "document"
  );
}

// Empêche toute traversée de chemin : sessionID et id ne quittent jamais leur segment.
function safeSeg(s: string): string {
  return String(s).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80) || "x";
}

export default tool({
  description:
    "Crée ou met à jour un DOCUMENT affiché dans le panneau « Documents » de l'UI (équivalent des Artifacts de " +
    "Claude) : page HTML/présentation, SVG, Markdown, extrait de code, export CSV. N'utilise PAS cet outil pour une " +
    "réponse textuelle normale — uniquement pour un livrable qu'Aaron voudra garder ouvert à côté de la conversation, " +
    "revoir en plein écran ou télécharger (rapport, mini-site, visualisation, script, export de données). " +
    "Pour PUBLIER UNE NOUVELLE VERSION du même document (ex: après une correction), rappelle exactement le même " +
    "`id` que la fois précédente au lieu d'en choisir un nouveau — l'UI garde alors l'historique des versions. " +
    "Stockage durable (Supabase) : utilise `list_artifacts` pour retrouver un document existant, `get_artifact` pour relire son contenu.",
  args: {
    id: tool.schema
      .string()
      .nullable()
      .optional()
      .describe(
        "Identifiant stable du document (slug court, ex: 'brief-client-x'). Omets-le pour un nouveau document ; " +
          "réutilise EXACTEMENT le même id pour publier une nouvelle version du même document.",
      ),
    title: tool.schema.string().describe("Titre affiché dans la liste des documents"),
    type: tool.schema
      .enum(["html", "svg", "markdown", "code", "csv", "text"])
      .describe("Type de contenu — détermine le rendu dans le viewer (html/svg → aperçu live, markdown → rendu, code/csv/text → lecture)"),
    language: tool.schema
      .string()
      .nullable()
      .optional()
      .describe("Langage du code affiché (uniquement si type=code), ex: python, typescript, sql"),
    content: tool.schema.string().describe("Contenu complet et final du document (pas un extrait)"),
  },
  execute: guardedExecute("create_artifact", 20_000, async (args: any, ctx: any) => {
    const sessionID = ctx?.sessionID;
    if (!sessionID) return S({ ok: false, error: "sessionID indisponible dans ce contexte" });

    const id = safeSeg(args.id || slugify(args.title));
    const sessionSeg = safeSeg(sessionID);
    const ext = EXT[args.type] || "txt";

    // Le numéro de version vient de la DB (source de vérité), pas d'un scan
    // disque : reste correct même si le cache fichiers a été perdu entre-temps.
    const existing = await gateway("artifacts", { params: { session_id: sessionID, slug: id, limit: 1 }, ctx });
    if (existing?.error) return S({ ok: false, error: `Gateway indisponible: ${existing.error}` });
    const version = (existing?.artifacts?.[0]?.version ?? 0) + 1;

    const dir = join(ROOT, sessionSeg, id);
    const filename = `v${version}.${ext}`;
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, filename), args.content, "utf8");
    } catch (e) {
      return S({ ok: false, error: `Écriture disque impossible: ${e instanceof Error ? e.message : String(e)}` });
    }

    const url = `/artifacts/${sessionSeg}/${id}/${filename}`;
    const persisted = await gateway("artifacts", {
      method: "POST",
      body: {
        session_id: sessionID,
        slug: id,
        title: args.title,
        type: args.type,
        language: args.language || null,
        content: args.content,
        url,
      },
      ctx,
    });
    if (persisted?.error) {
      // Le fichier existe et est servi normalement ; seule la persistance
      // durable (Supabase) a échoué — le signaler sans faire échouer l'outil.
      return S({
        ok: true,
        id,
        title: args.title,
        type: args.type,
        version,
        url,
        warning: `Non persisté en base (récupérable au prochain essai) : ${persisted.error}`,
      });
    }

    return S({
      ok: true,
      id,
      title: args.title,
      type: args.type,
      language: args.language || null,
      version: persisted.version ?? version,
      bytes: Buffer.byteLength(args.content, "utf8"),
      url,
      updatedAt: persisted.updated_at ?? new Date().toISOString(),
    });
  }),
});
