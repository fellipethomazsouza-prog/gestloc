// LocaGest · ler-nota
// Lê foto ou PDF de nota fiscal de manutenção com a IA da Anthropic e devolve os campos em JSON.
// A chave fica no segredo ANTHROPIC_API_KEY do Supabase, nunca no site.
import { createClient } from "jsr:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const resp = (obj: unknown, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const PROMPT = `Você recebe a foto ou o PDF de uma nota fiscal, recibo ou orçamento de manutenção de um carro (Brasil).
Extraia os dados e responda SOMENTE com um JSON válido, sem texto antes ou depois, neste formato:
{"numero_nota":string|null,"data":"AAAA-MM-DD"|null,"prestador":string|null,"cnpj":string|null,"placa":string|null,"km":number|null,
 "itens":[{"descricao":string,"valor":number|null}],"servico_resumo":string|null,"valor_total":number|null,"confianca":"alta"|"media"|"baixa"}
Regras:
- "prestador" é a oficina/mecânica que fez o serviço (nome fantasia se houver).
- "data" é a data do serviço ou da emissão.
- "placa" no formato ABC1D23 ou ABC1234, sem traço, se aparecer.
- "km" só se a nota mostrar a quilometragem do carro.
- "itens": peças e serviços, cada um com o valor total da linha. Mão de obra também é item.
- "servico_resumo": frase curta com o que foi feito, ex.: "Troca de óleo, filtro de óleo e pastilhas".
- "valor_total": valor final pago. Números com ponto decimal (ex.: 896.5), sem R$.
- Use null quando não encontrar. Não invente.`;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return resp({ erro: "Use POST" }, 405);
  try {
    const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: u } = await admin.auth.getUser(jwt);
    const email = u?.user?.email?.toLowerCase();
    if (!email) return resp({ erro: "Faça login de novo." }, 401);
    const { data: pf } = await admin.from("perfis").select("papel").eq("email", email).maybeSingle();
    if (!pf || pf.papel !== "locadora") return resp({ erro: "Só a locadora pode ler notas." }, 403);

    const chave = Deno.env.get("ANTHROPIC_API_KEY");
    if (!chave) return resp({ erro: "A chave da IA ainda não foi configurada no Supabase." }, 503);

    const { arquivo, tipo } = await req.json();
    if (!arquivo || !tipo) return resp({ erro: "Arquivo não recebido." }, 400);
    if (arquivo.length > 7_000_000) return resp({ erro: "Arquivo grande demais. Use até 5 MB." }, 413);
    const ehPdf = tipo === "application/pdf";
    if (!ehPdf && !["image/jpeg", "image/png", "image/webp"].includes(tipo)) return resp({ erro: "Use foto (JPG/PNG) ou PDF." }, 415);

    const bloco = ehPdf
      ? { type: "document", source: { type: "base64", media_type: "application/pdf", data: arquivo } }
      : { type: "image", source: { type: "base64", media_type: tipo, data: arquivo } };

    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": chave, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model: Deno.env.get("MODELO_IA") || "claude-sonnet-5-5",
        max_tokens: 1500,
        messages: [{ role: "user", content: [bloco, { type: "text", text: PROMPT }] }],
      }),
    });
    const j = await r.json();
    if (!r.ok) return resp({ erro: "A IA não conseguiu ler: " + (j?.error?.message || r.status) }, 502);
    const texto = (j.content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("");
    const ini = texto.indexOf("{"), fim = texto.lastIndexOf("}");
    if (ini < 0 || fim < ini) return resp({ erro: "Não consegui entender a nota." }, 422);
    const dados = JSON.parse(texto.slice(ini, fim + 1));
    return resp({ dados });
  } catch (e) {
    return resp({ erro: "Falha ao ler a nota: " + String((e as Error)?.message || e) }, 500);
  }
});
