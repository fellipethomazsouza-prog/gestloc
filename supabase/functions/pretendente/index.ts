// LocaGest · pretendente
// Formulário público do pretendente à locação (por link com token) + análise de risco pela IA.
// - Pretendente (sem login, só com o token do convite): ver, arquivo, enviar.
// - Locadora (logada): analisar de novo, url (abrir documento).
// Documentos ficam no bucket privado "pretendentes". Chave da IA: segredo ANTHROPIC_API_KEY.
// Consulta paga (Serasa/processos): pronta para ligar com os segredos CONSULTA_API_URL e CONSULTA_API_KEY.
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
const adm = createClient(URL_SB, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "");
const BUCKET = "pretendentes";
const CAMPOS: Record<string, string> = {
  cnh: "CNH (frente e verso ou CNH digital)",
  comprovante: "Comprovante de residência",
  antecedentes: "Certidão de antecedentes criminais (Polícia Federal)",
  certidao_tj: "Certidão de processos do Tribunal de Justiça (cível e criminal)",
  pontos_cnh: "Print da pontuação da CNH (Carteira Digital de Trânsito)",
  serasa: "Print da consulta do CPF no Serasa",
  selfie: "Selfie da pessoa segurando a CNH",
};
// o que a locadora escolheu pedir (gravado no convite); convites antigos usam o padrão
const DOCS_PD: Record<string, string> = { cnh: "obrig", comprovante: "obrig", antecedentes: "opc", certidao_tj: "opc", pontos_cnh: "opc", serasa: "opc", selfie: "nao" };
const CAMPOS_PD: Record<string, string> = { nascimento: "obrig", email: "opc", endereco: "opc", app: "opc", cnh_numero: "obrig", cnh_categoria: "opc", cnh_validade: "opc", renda: "nao", referencia: "nao" };
function cfgDe(p: any) {
  const c = p.config || {};
  return { campos: { ...CAMPOS_PD, ...(c.campos || {}) }, docs: { ...DOCS_PD, ...(c.docs || {}) }, extras: Array.isArray(c.extras) ? c.extras : [] };
}
const TIPOS = ["image/jpeg", "image/png", "image/webp", "application/pdf"];

async function porToken(token: string) {
  if (!token || token.length < 16) return null;
  const { data } = await adm.from("pretendentes").select("*").eq("token", token).maybeSingle();
  return data;
}
async function locadora(req: Request) {
  const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const cli = createClient(URL_SB, CHAVE_PUBLICA, { global: { headers: { Authorization: `Bearer ${jwt}` } } });
  const { data: u } = await cli.auth.getUser(jwt);
  const email = u?.user?.email?.toLowerCase();
  if (!email) return null;
  const { data: pf } = await cli.from("perfis").select("papel").eq("email", email).maybeSingle();
  return pf?.papel === "locadora" ? email : null;
}
const b64 = (buf: ArrayBuffer) => {
  const u = new Uint8Array(buf); let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};

// ---------- Consulta paga (deixada pronta) ----------
// Quando houver contrato com um serviço (ex.: bureau de crédito / processos), configure CONSULTA_API_URL e CONSULTA_API_KEY.
// Espera-se uma resposta JSON com campos parecidos com os do "extraido" abaixo; o que vier substitui o lido nos documentos.
async function consultaExterna(cpf: string): Promise<Record<string, unknown> | null> {
  const url = Deno.env.get("CONSULTA_API_URL"), key = Deno.env.get("CONSULTA_API_KEY");
  if (!url || !key || !cpf) return null;
  try {
    const r = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify({ cpf }) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

const PROMPT = (d: any) => `Você analisa documentos de uma pessoa que quer alugar um carro de uma locadora no Brasil.
Dados informados por ela: nome "${d.nome || ""}", CPF "${d.cpf || ""}", nascimento "${d.nascimento || ""}", CNH nº "${d.cnh_numero || ""}".
Os documentos vêm em seguida, cada um com o título antes. Leia com atenção e responda SOMENTE com JSON válido, sem texto fora dele:
{"nome_confere":true|false|null,"cpf_confere":true|false|null,
 "cnh":{"situacao":"regular"|"suspensa"|"cassada"|"vencida"|null,"validade":"AAAA-MM-DD"|null,"categoria":string|null,"pontos":number|null},
 "antecedentes":"nada_consta"|"consta"|"sem_documento",
 "processos_criminais":number|null,"processos_civeis":number|null,"execucoes_cobranca":number|null,
 "serasa_score":number|null,"serasa_restricoes":number|null,"serasa_valor_dividas":number|null,
 "comprovante_nome_confere":true|false|null,
 "documentos_suspeitos":[string],"observacoes":[string]}
Regras:
- "nome_confere"/"cpf_confere": se o nome e o CPF nos documentos batem com os informados (null se não der para ver).
- "pontos": pontos na CNH nos últimos 12 meses, se algum documento mostrar.
- "antecedentes": "nada_consta" se a certidão diz que não há registros; "consta" se há; "sem_documento" se não veio certidão legível.
- Processos: conte os processos listados nas certidões do tribunal (criminais, cíveis, e os de execução/cobrança/dívida). 0 se a certidão é negativa; null se não veio certidão.
- Serasa: score e restrições/negativações se vier print; null se não veio.
- "documentos_suspeitos": sinais de montagem, edição, data vencida ou documento de outra pessoa.
- "observacoes": frases curtas em português com o que for relevante. Não invente.`;

function calcular(x: any, temDoc: Record<string, boolean>) {
  const riscos: { p: number; txt: string }[] = [];
  const add = (p: number, txt: string) => riscos.push({ p, txt });
  if (x.nome_confere === false || x.cpf_confere === false) add(30, "Nome ou CPF dos documentos não bate com o informado");
  if ((x.documentos_suspeitos || []).length) add(25, "Documento com sinal de problema: " + x.documentos_suspeitos.join("; "));
  const c = x.cnh || {};
  if (c.situacao === "suspensa" || c.situacao === "cassada") add(50, "CNH " + c.situacao);
  else if (c.situacao === "vencida") add(25, "CNH vencida");
  if (c.pontos != null) { if (c.pontos >= 20) add(30, `CNH com ${c.pontos} pontos (muitas multas)`); else if (c.pontos >= 10) add(15, `CNH com ${c.pontos} pontos`); else if (c.pontos > 0) add(5, `CNH com ${c.pontos} pontos`); }
  else if (!temDoc.pontos_cnh) add(8, "Não enviou a pontuação da CNH");
  if (x.antecedentes === "consta") add(45, "Certidão de antecedentes com registro criminal");
  else if (x.antecedentes !== "nada_consta") add(15, "Não enviou certidão de antecedentes criminais legível");
  if (x.processos_criminais > 0) add(35, `${x.processos_criminais} processo(s) criminal(is) no Tribunal`);
  if (x.execucoes_cobranca > 0) add(Math.min(25, 10 * x.execucoes_cobranca), `${x.execucoes_cobranca} processo(s) de cobrança/execução (dívidas na Justiça)`);
  if (x.processos_civeis > 0) add(Math.min(15, 5 * x.processos_civeis), `${x.processos_civeis} processo(s) cível(is)`);
  if (x.processos_criminais == null && x.processos_civeis == null && !temDoc.certidao_tj) add(10, "Não enviou certidão do Tribunal de Justiça");
  if (x.serasa_restricoes > 0) add(20, `${x.serasa_restricoes} restrição(ões) no Serasa` + (x.serasa_valor_dividas ? ` (R$ ${Number(x.serasa_valor_dividas).toLocaleString("pt-BR")})` : ""));
  if (x.serasa_score != null) { if (x.serasa_score < 300) add(20, `Score Serasa baixo (${x.serasa_score})`); else if (x.serasa_score < 500) add(10, `Score Serasa médio-baixo (${x.serasa_score})`); }
  else if (!temDoc.serasa) add(8, "Não enviou a consulta do Serasa");
  if (x.comprovante_nome_confere === false) add(5, "Comprovante de residência em nome de outra pessoa");
  const score = Math.min(100, riscos.reduce((s, r) => s + r.p, 0));
  return { score, nivel: score <= 30 ? "baixo" : score <= 60 ? "medio" : "alto", riscos: riscos.sort((a, b) => b.p - a.p) };
}

async function analisar(p: any) {
  const chave = Deno.env.get("ANTHROPIC_API_KEY");
  const temDoc: Record<string, boolean> = {};
  const blocos: any[] = [];
  for (const [campo, a] of Object.entries<any>(p.arquivos || {})) {
    const { data } = await adm.storage.from(BUCKET).download(a.path);
    if (!data) continue;
    temDoc[campo] = true;
    blocos.push({ type: "text", text: "Documento: " + (CAMPOS[campo] || campo) });
    const dados = b64(await data.arrayBuffer());
    blocos.push(a.tipo === "application/pdf"
      ? { type: "document", source: { type: "base64", media_type: "application/pdf", data: dados } }
      : { type: "image", source: { type: "base64", media_type: a.tipo, data: dados } });
  }
  let extraido: any = {};
  if (!chave) return { erro: "A chave da IA ainda não foi configurada no Supabase.", em: new Date().toISOString() };
  if (blocos.length) {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": chave, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: Deno.env.get("MODELO_IA") || "claude-sonnet-5-5", max_tokens: 1500, messages: [{ role: "user", content: [...blocos, { type: "text", text: PROMPT(p.dados || {}) }] }] }),
    });
    const j = await r.json();
    if (!r.ok) return { erro: "A IA não conseguiu analisar: " + (j?.error?.message || r.status), em: new Date().toISOString() };
    const t = (j.content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("");
    try { extraido = JSON.parse(t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1)); } catch { return { erro: "Não consegui entender a análise da IA.", em: new Date().toISOString() }; }
  }
  const ext = await consultaExterna(String(p.dados?.cpf || "").replace(/\D/g, ""));
  if (ext) extraido = { ...extraido, ...ext, fonte: "consulta" };
  return { ...calcular(extraido, temDoc), extraido, em: new Date().toISOString() };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return resp({ erro: "Use POST" }, 405);
  try {
    const raw = await req.text();
    if (raw.length > 9_000_000) return resp({ erro: "Arquivo grande demais. Use até 5 MB." }, 413);
    const b = JSON.parse(raw || "{}");
    const acao = String(b.acao || "");

    if (acao === "ver" || acao === "arquivo" || acao === "enviar") {
      const p = await porToken(String(b.token || ""));
      if (!p) return resp({ erro: "Link inválido. Peça um novo link à locadora." }, 404);
      if (acao === "ver") return resp({ nome: p.nome_convite, empresa: p.empresa, status: p.status, enviados: Object.keys(p.arquivos || {}), config: p.config || null });
      if (p.status !== "convite") return resp({ erro: "Este cadastro já foi enviado. Obrigado!" }, 409);
      if (acao === "arquivo") {
        const campo = String(b.campo || ""), tipo = String(b.tipo || "");
        if (!CAMPOS[campo] || cfgDe(p).docs[campo] === "nao") return resp({ erro: "Documento desconhecido." }, 400);
        if (!TIPOS.includes(tipo)) return resp({ erro: "Use foto (JPG/PNG) ou PDF." }, 415);
        const bin = Uint8Array.from(atob(String(b.arquivo || "")), (c) => c.charCodeAt(0));
        if (!bin.length || bin.length > 6_000_000) return resp({ erro: "Arquivo vazio ou maior que 5 MB." }, 413);
        const path = `${p.id}/${campo}.${tipo === "application/pdf" ? "pdf" : tipo.split("/")[1]}`;
        const up = await adm.storage.from(BUCKET).upload(path, bin, { contentType: tipo, upsert: true });
        if (up.error) return resp({ erro: "Não consegui guardar o arquivo. Tente de novo." }, 500);
        const arquivos = { ...(p.arquivos || {}), [campo]: { path, tipo, em: new Date().toISOString() } };
        await adm.from("pretendentes").update({ arquivos }).eq("id", p.id);
        return resp({ ok: true });
      }
      // enviar
      const d = b.dados || {};
      const cpf = String(d.cpf || "").replace(/\D/g, "");
      const cfg = cfgDe(p);
      if (!d.nome || cpf.length !== 11 || !d.whatsapp) return resp({ erro: "Preencha nome, CPF e WhatsApp." }, 400);
      const faltaCampo = Object.entries(cfg.campos).filter(([k, v]) => v === "obrig" && !d[k]).map(([k]) => k);
      if (faltaCampo.length) return resp({ erro: "Preencha os campos com *." }, 400);
      if (d.consentimento !== true) return resp({ erro: "É preciso autorizar a análise dos dados." }, 400);
      const faltaDoc = Object.entries(cfg.docs).filter(([k, v]) => v === "obrig" && !p.arquivos?.[k]).map(([k]) => CAMPOS[k] || k);
      if (faltaDoc.length) return resp({ erro: "Anexe: " + faltaDoc.join(", ") + "." }, 400);
      if (Array.isArray(d.extras)) d.extras = d.extras.slice(0, 20).map((x: any) => ({ pergunta: String(x.pergunta || "").slice(0, 200), resposta: String(x.resposta || "").slice(0, 500) }));
      const dados = Object.fromEntries(Object.entries(d).map(([k, v]) => [k, typeof v === "string" ? v.slice(0, 300) : v]));
      dados.consentimento_em = new Date().toISOString();
      await adm.from("pretendentes").update({ dados, status: "enviado", enviado_em: new Date().toISOString() }).eq("id", p.id);
      const analise = await analisar({ ...p, dados });
      await adm.from("pretendentes").update({ analise }).eq("id", p.id);
      return resp({ ok: true });
    }

    // ---------- Locadora ----------
    if (!(await locadora(req))) return resp({ erro: "Faça login como locadora." }, 401);
    const { data: p } = await adm.from("pretendentes").select("*").eq("id", String(b.id || "")).maybeSingle();
    if (!p) return resp({ erro: "Pretendente não encontrado." }, 404);
    if (acao === "analisar") {
      const analise = await analisar(p);
      await adm.from("pretendentes").update({ analise }).eq("id", p.id);
      return resp({ analise });
    }
    if (acao === "url") {
      const a = (p.arquivos || {})[String(b.campo || "")];
      if (!a) return resp({ erro: "Documento não enviado." }, 404);
      const { data } = await adm.storage.from(BUCKET).createSignedUrl(a.path, 300);
      return resp({ url: data?.signedUrl });
    }
    if (acao === "excluir") {
      const paths = Object.values<any>(p.arquivos || {}).map((a) => a.path);
      if (paths.length) await adm.storage.from(BUCKET).remove(paths);
      await adm.from("pretendentes").delete().eq("id", p.id);
      return resp({ ok: true });
    }
    return resp({ erro: "Ação desconhecida." }, 400);
  } catch (e) {
    return resp({ erro: "Falha: " + String((e as Error)?.message || e) }, 500);
  }
});
