// LocaGest · whats
// Ponte entre o site e o WAHA (WhatsApp por QR code) que roda no servidor da Oracle.
// - Site (locadora logada): status, conectar (QR), enviar texto, desconectar.
// - WAHA (webhook assinado com HMAC-SHA512): grava as mensagens recebidas na tabela whats_msgs.
// Segredos no Supabase: WAHA_URL (https://...sslip.io) e WAHA_API_KEY. Nada disso fica no site.
import { createClient } from "jsr:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const resp = (obj: unknown, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const URL_SB = Deno.env.get("SUPABASE_URL")!;
const CHAVE_PUBLICA = Deno.env.get("SUPABASE_ANON_KEY") || "sb_publishable_hvG7OKmTIB6Ch7YHt6dmAQ_wAlp12Jt";
const CHAVE_SERVICO = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const WAHA = (Deno.env.get("WAHA_URL") || "").replace(/\/+$/, "");
const WAHA_KEY = Deno.env.get("WAHA_API_KEY") || "";
const SESSAO = "default";

async function waha(caminho: string, init: RequestInit = {}) {
  const r = await fetch(WAHA + caminho, {
    ...init,
    headers: { "X-Api-Key": WAHA_KEY, "Content-Type": "application/json", Accept: "application/json", ...(init.headers || {}) },
  });
  const txt = await r.text();
  let dados: any = null;
  try { dados = txt ? JSON.parse(txt) : null; } catch { dados = txt; }
  return { ok: r.ok, status: r.status, dados };
}

const digitos = (s: string) => String(s || "").replace(/\D/g, "");
function telBR(s: string) {
  const d = digitos(s);
  return d.length >= 10 && d.length <= 11 ? "55" + d : d;
}

async function hmacHex(chave: string, corpo: string) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(chave), { name: "HMAC", hash: "SHA-512" }, false, ["sign"]);
  const s = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(corpo));
  return [...new Uint8Array(s)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function iguais(a: string, b: string) {
  if (a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}

// ---------- Webhook do WAHA ----------
async function webhook(req: Request, corpo: string) {
  const assinatura = (req.headers.get("x-webhook-hmac") || "").toLowerCase();
  if (!WAHA_KEY || !assinatura || !iguais(assinatura, await hmacHex(WAHA_KEY, corpo))) return resp({ erro: "assinatura" }, 401);
  const ev = JSON.parse(corpo);
  if (ev.event !== "message" || !ev.payload) return resp({ ok: true });
  const p = ev.payload;
  const chat = String(p.from || "");
  if (!chat || p.fromMe || /@g\.us$|@newsletter$|status@broadcast/.test(chat)) return resp({ ok: true });
  const texto = String(p.body || (p.hasMedia ? "(mídia: abra no celular do WhatsApp)" : "")).slice(0, 4000);
  const adm = createClient(URL_SB, CHAVE_SERVICO);
  await adm.from("whats_msgs").upsert({
    wa_id: String(p.id || crypto.randomUUID()),
    chat,
    telefone: chat.endsWith("@c.us") ? digitos(chat) : null,
    nome: String(p.notifyName || p._data?.notifyName || p._data?.Info?.PushName || "").slice(0, 80) || null,
    texto,
    de_mim: false,
    quando: p.timestamp ? new Date(p.timestamp * 1000).toISOString() : new Date().toISOString(),
  }, { onConflict: "wa_id", ignoreDuplicates: true });
  return resp({ ok: true });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return resp({ erro: "Use POST" }, 405);
  const corpo = await req.text();
  if (corpo.length > 200_000) return resp({ erro: "grande demais" }, 413);
  try {
    if (req.headers.get("x-webhook-request-id") || req.headers.get("x-webhook-hmac")) return await webhook(req, corpo);

    // ---------- Pedido do site: só locadora logada ----------
    const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const cli = createClient(URL_SB, CHAVE_PUBLICA, { global: { headers: { Authorization: `Bearer ${jwt}` } } });
    const { data: u } = await cli.auth.getUser(jwt);
    const email = u?.user?.email?.toLowerCase();
    if (!email) return resp({ erro: "Faça login de novo." }, 401);
    const { data: pf } = await cli.from("perfis").select("papel").eq("email", email).maybeSingle();
    if (!pf || pf.papel !== "locadora") return resp({ erro: "Só a locadora usa o WhatsApp." }, 403);
    if (!WAHA || !WAHA_KEY) return resp({ erro: "O servidor do WhatsApp ainda não foi configurado." }, 503);

    const b = JSON.parse(corpo || "{}");
    const acao = String(b.acao || "status");

    if (acao === "status") {
      const r = await waha(`/api/sessions/${SESSAO}`);
      if (r.status === 404) return resp({ status: "SEM_SESSAO" });
      if (!r.ok) return resp({ erro: "Servidor do WhatsApp não respondeu (" + r.status + ")." }, 502);
      return resp({ status: r.dados?.status || "?", numero: digitos(r.dados?.me?.id || ""), nome: r.dados?.me?.pushName || "" });
    }

    if (acao === "conectar") {
      let s = await waha(`/api/sessions/${SESSAO}`);
      if (s.status === 404) s = await waha(`/api/sessions`, { method: "POST", body: JSON.stringify({ name: SESSAO, start: true }) });
      else if (s.dados?.status === "STOPPED" || s.dados?.status === "FAILED") await waha(`/api/sessions/${SESSAO}/start`, { method: "POST" });
      if (s.dados?.status === "WORKING") return resp({ status: "WORKING" });
      for (let i = 0; i < 8; i++) {
        const st = await waha(`/api/sessions/${SESSAO}`);
        if (st.dados?.status === "WORKING") return resp({ status: "WORKING" });
        if (st.dados?.status === "SCAN_QR_CODE") {
          const q = await waha(`/api/${SESSAO}/auth/qr?format=image`);
          if (q.ok && q.dados?.data) return resp({ status: "SCAN_QR_CODE", qr: `data:${q.dados.mimetype || "image/png"};base64,${q.dados.data}` });
        }
        await new Promise((r) => setTimeout(r, 1500));
      }
      return resp({ status: "STARTING" });
    }

    if (acao === "enviar") {
      const texto = String(b.texto || "").trim().slice(0, 4000);
      if (!texto) return resp({ erro: "Mensagem vazia." }, 400);
      let chat = String(b.chat || "");
      if (!/@(c\.us|lid)$/.test(chat)) {
        const tel = telBR(b.telefone || chat);
        if (tel.length < 12) return resp({ erro: "Número de WhatsApp inválido." }, 400);
        const c = await waha(`/api/contacts/check-exists?phone=${tel}&session=${SESSAO}`);
        if (c.ok && c.dados && c.dados.numberExists === false) return resp({ erro: "Esse número não tem WhatsApp." }, 404);
        chat = c.dados?.chatId || tel + "@c.us";
      }
      const r = await waha(`/api/sendText`, { method: "POST", body: JSON.stringify({ session: SESSAO, chatId: chat, text: texto }) });
      if (!r.ok) return resp({ erro: "Não consegui enviar (" + r.status + "). Veja se o WhatsApp está conectado." }, 502);
      const adm = createClient(URL_SB, CHAVE_SERVICO);
      await adm.from("whats_msgs").insert({
        wa_id: String(r.dados?.id?._serialized || r.dados?.id || crypto.randomUUID()),
        chat, telefone: chat.endsWith("@c.us") ? digitos(chat) : null, texto, de_mim: true, lida: true, enviado_por: email,
      });
      return resp({ ok: true, chat });
    }

    if (acao === "desconectar") {
      await waha(`/api/sessions/${SESSAO}/logout`, { method: "POST" });
      return resp({ ok: true });
    }
    return resp({ erro: "Ação desconhecida." }, 400);
  } catch (e) {
    return resp({ erro: "Falha no WhatsApp: " + String((e as Error)?.message || e) }, 500);
  }
});
