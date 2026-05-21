import { redirect } from "next/navigation";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { ChatClient } from "./chat-client";
import Image from "next/image";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "LaHaut Agent",
};

export default async function LeadAgentPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const svc = await createServiceClient();
  const { data: chats } = await svc
    .from("agent_chats")
    .select("id, opencode_session_id, title, created_at, last_message_at")
    .eq("user_id", user.id)
    .order("last_message_at", { ascending: false })
    .limit(100);

  return (
    <div className="animate-fade-in">
      <div className="mb-8 flex items-center gap-4 border-b border-border pb-6">
        <Image
          src="/lahaut-agent-logo.png"
          alt="LaHaut Agent"
          width={48}
          height={48}
          className="h-12 w-12 rounded-md object-contain"
          priority
        />
        <div>
          <p className="label-eyebrow mb-0.5">Agent IA</p>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground md:text-3xl">
            LaHaut Agent
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Recherche, enrichit et qualifie tes leads B2B. Accessible ici et sur Telegram.
          </p>
        </div>
      </div>
      <ChatClient initialChats={chats ?? []} userEmail={user.email ?? ""} />
    </div>
  );
}
