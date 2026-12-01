/**
 * Prepara um banco Supabase/PostgreSQL VAZIO para comecar o sistema do zero.
 *
 *   DATABASE_URL=<uri> node scripts/iniciar-banco-novo.mjs --confirmar
 *   (opcional) --email-admin=... --email-gerente=... --email-caixa=...
 *
 * - aplica lib/schema-postgres.sql (schema `banho_encanto`);
 * - cria a loja e o galpao, configuracoes, formas de pagamento, unidades e as
 *   listas de apoio do cadastro (categorias, cores, texturas, comprimentos...);
 * - cria 3 acessos: admin master, gerente e operador de caixa, com senha e PIN
 *   aleatorios gravados SO em data/acessos-iniciais.txt (ignorado pelo Git);
 * - nao cria produtos, clientes nem vendas;
 * - recusa banco que ja tenha usuarios ou produtos, e roda tudo numa transacao.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { randomBytes, randomInt, scryptSync } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { Pool } from "pg";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const arg = (nome, padrao) => process.argv.find((a) => a.startsWith(`--${nome}=`))?.slice(nome.length + 3) || padrao;

if (!process.argv.includes("--confirmar")) {
  console.error("Uso: DATABASE_URL=<uri> node scripts/iniciar-banco-novo.mjs --confirmar");
  process.exit(2);
}
if (!process.env.DATABASE_URL) {
  console.error("Configure DATABASE_URL com a URI do Supabase novo.");
  process.exit(2);
}

const acessos = [
  { papel: "admin", nome: "Administrador", apelido: "Admin", email: arg("email-admin", "admin@banhodeencanto.com.br"), rotulo: "Admin master" },
  { papel: "gerente", nome: "Gerente", apelido: "Gerente", email: arg("email-gerente", "gerente@banhodeencanto.com.br"), rotulo: "Gerente" },
  { papel: "operador", nome: "Caixa", apelido: "Caixa", email: arg("email-caixa", "caixa@banhodeencanto.com.br"), rotulo: "Operador de caixa" },
];
for (const a of acessos) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a.email)) throw new Error(`E-mail invalido para ${a.rotulo}: ${a.email}`);
}

const hashSenha = (senha) => {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${scryptSync(senha, salt, 64).toString("hex")}`;
};
// Sem caracteres ambiguos (0/O, 1/l/I) para digitar no celular.
const ALFABETO = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789";
const novaSenha = () => Array.from({ length: 12 }, () => ALFABETO[randomInt(ALFABETO.length)]).join("");
const pins = new Set();
const novoPin = () => {
  let p;
  do { p = String(randomInt(1000000)).padStart(6, "0"); } while (pins.has(p));
  pins.add(p);
  return p;
};

const url = new URL(process.env.DATABASE_URL);
const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
if (!local && !url.searchParams.has("sslmode")) url.searchParams.set("sslmode", "require");
if (!local && !url.searchParams.has("uselibpqcompat")) url.searchParams.set("uselibpqcompat", "true");
const pool = new Pool({ connectionString: url.toString(), max: 1, connectionTimeoutMillis: 20000 });
const db = await pool.connect();
const q = (sql, params = []) => db.query(sql, params);

try {
  console.log(`Banco: ${decodeURIComponent(url.username)}@${url.host}`);
  await q(readFileSync(join(root, "lib", "schema-postgres.sql"), "utf8"));
  console.log("1. Schema banho_encanto aplicado.");

  await q("BEGIN");
  await q("SET LOCAL search_path = banho_encanto, pg_catalog");
  const ocupado = (await q("SELECT (SELECT COUNT(*) FROM usuarios)::int u, (SELECT COUNT(*) FROM produtos)::int p")).rows[0];
  if (ocupado.u || ocupado.p) {
    throw new Error(`O banco ja tem ${ocupado.u} usuario(s) e ${ocupado.p} produto(s). Nada foi alterado.`);
  }

  /* Loja e galpao (estoques separados) */
  const loja = (await q(`INSERT INTO lojas(nome, apelido, eh_deposito, padrao, ativa)
    VALUES ('Banho de Encanto - Loja', 'BANHO DE ENCANTO', 0, 1, 1) RETURNING id`)).rows[0].id;
  await q(`INSERT INTO lojas(nome, apelido, eh_deposito, padrao, ativa) VALUES ('Galpao', 'GALPAO', 1, 0, 1)`);

  const configuracoes = [
    ["empresa_nome", "Banho de Encanto", "Nome fantasia exibido no sistema e no cupom"],
    ["empresa_slogan", "Cabelos Sinteticos", "Assinatura da marca"],
    ["cupom_mensagem", "Obrigado pela preferencia! Volte sempre <3", "Mensagem no rodape do cupom"],
    ["cupom_impressora", "80mm", "58mm | 80mm | a4"],
    ["cupom_imprimir_automatico", "1", "Imprime o cupom automaticamente ao finalizar"],
    ["cupom_mostrar_cnpj", "1", "Exibe CNPJ no cupom"],
    ["cupom_desconto_max_pct", "20", "Desconto maximo que o operador pode dar sem senha"],
    ["pdv_permite_estoque_negativo", "0", "Bloqueia venda sem saldo"],
    ["pdv_leitor_codigo_barras", "1", "Foca o campo de codigo de barras automaticamente"],
    ["estoque_metodo_custo", "medio", "medio | ultimo"],
  ];
  for (const c of configuracoes) await q("INSERT INTO configuracoes(chave, valor, descricao) VALUES ($1,$2,$3)", c);

  const unidades = [["UN", "Unidade"], ["PCT", "Pacote"], ["CX", "Caixa"], ["KG", "Quilograma"], ["MT", "Metro"], ["PAR", "Par"], ["KIT", "Kit"]];
  for (const u of unidades) await q("INSERT INTO unidades_medida(sigla, nome) VALUES ($1,$2)", u);

  const formas = [
    ["Dinheiro", "dinheiro", 0, 0, 1, 1],
    ["PIX", "pix", 0, 0, 0, 1],
    ["Cartao de Debito", "debito", 0, 1, 0, 1],
    ["Cartao de Credito", "credito", 0, 30, 0, 1],
    ["Fiado", "fiado", 0, 30, 0, 0],
  ];
  for (const [i, f] of formas.entries()) {
    await q(`INSERT INTO formas_pagamento(nome, tipo, taxa_pct, prazo_dias, aceita_troco, entra_no_caixa, ordem)
      VALUES ($1,$2,$3,$4,$5,$6,$7)`, [...f, i + 1]);
  }

  /* Listas de apoio do cadastro de produtos (editaveis em Cadastros) */
  const categorias = {
    Cabelos: ["Jumbo Braid", "Box Braid", "Crochet", "Mega Hair", "Aplique / Tic Tac", "Peruca", "Lace"],
    Acessorios: ["Agulha de Crochet", "Linha de Costura", "Rede / Touca", "Presilha", "Elastico", "Kit Tranca"],
    Cosmeticos: ["Shampoo", "Condicionador", "Oleo Capilar", "Gel / Fixador", "Cola e Removedor"],
    Ferramentas: ["Secador", "Prancha", "Escova", "Tesoura", "Boneca Cabeca"],
  };
  const slug = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  for (const [i, [pai, filhas]] of Object.entries(categorias).entries()) {
    const paiId = (await q("INSERT INTO categorias(nome, slug, ordem) VALUES ($1,$2,$3) RETURNING id", [pai, slug(pai), i + 1])).rows[0].id;
    for (const [j, f] of filhas.entries()) {
      await q("INSERT INTO categorias(nome, pai_id, slug, ordem) VALUES ($1,$2,$3,$4)", [f, paiId, slug(f), j + 1]);
    }
  }
  const cores = [
    ["Preto", "1", "preto", "#161616"], ["Preto Natural", "1B", "preto", "#221C1A"],
    ["Castanho Escuro", "2", "castanho", "#33241C"], ["Castanho Medio", "4", "castanho", "#54402C"],
    ["Castanho Claro", "6", "castanho", "#6E5136"], ["Castanho Muito Claro", "8", "castanho", "#8C6A45"],
    ["Castanho Dourado", "30", "castanho", "#9A6B33"], ["Mel", "27", "loiro", "#B98C4A"],
    ["Castanho Avermelhado", "33", "ruivo", "#6E3520"], ["Vinho", "99J", "colorido", "#5A1226"],
    ["Ruivo", "130", "ruivo", "#8C3A18"], ["Ruivo Intenso", "350", "ruivo", "#A33A10"],
    ["Preto e Mel", "M1B/27", "mescla", "#3A2A20"], ["Prateado", "60", "acinzentado", "#A9A9A9"],
    ["Loiro Platinado", "613", "loiro", "#E2CE96"], ["Loiro Claro", "24", "loiro", "#CDAE72"],
    ["Azul", "900", "colorido", "#1B3A8C"], ["Rosa", "800", "colorido", "#C2467E"],
    ["Verde", "700", "colorido", "#1F7A4D"], ["Roxo", "600", "colorido", "#6A3CA0"],
  ];
  for (const [i, c] of cores.entries()) await q("INSERT INTO cores(nome, codigo, familia, hex, ordem) VALUES ($1,$2,$3,$4,$5)", [...c, i + 1]);
  for (const [i, t] of ["Liso", "Ondulado", "Cacheado", "Crespo", "Jumbo", "Bob", "Yaki", "Nao aplicavel"].entries()) {
    await q("INSERT INTO texturas(nome, ordem) VALUES ($1,$2)", [t, i + 1]);
  }
  for (const [i, [v, u]] of [[40, "cm"], [50, "cm"], [60, "cm"], [80, "cm"], [100, "cm"], [24, "pol"], [30, "pol"]].entries()) {
    await q("INSERT INTO comprimentos(valor, unidade, rotulo, ordem) VALUES ($1,$2,$3,$4)", [v, u, `${v} ${u}`, i + 1]);
  }
  for (const [i, t] of ["Cabelo", "Acessorio", "Cosmetico", "Ferramenta", "Peruca"].entries()) {
    await q("INSERT INTO tipos_produto(nome, ordem) VALUES ($1,$2)", [t, i + 1]);
  }
  for (const m of ["Sintetico", "Organico", "Humano", "Misto", "Fibra Natural", "Nao aplicavel"]) await q("INSERT INTO materiais(nome) VALUES ($1)", [m]);
  for (const f of ["Kanekalon", "Toyokalon", "Modacrylic", "Polipropileno", "Fibra Premium", "Nao aplicavel"]) await q("INSERT INTO tipos_fibra(nome) VALUES ($1)", [f]);
  for (const t of ["Tranca", "Box Braids", "Crochet", "Entrelace", "Mega Hair", "Twist", "Nago", "Uso direto"]) await q("INSERT INTO tecnicas(nome) VALUES ($1)", [t]);
  for (const p of ["Adulto", "Infantil", "Profissional", "Unissex"]) await q("INSERT INTO publicos(nome) VALUES ($1)", [p]);
  console.log("2. Loja, galpao, configuracoes, pagamentos e listas de apoio criados.");

  /* Acessos */
  const linhas = [];
  for (const a of acessos) {
    const senha = novaSenha();
    const pin = novoPin();
    await q(`INSERT INTO usuarios(nome, apelido, email, senha_hash, pin, papel, comissao_pct, loja_id, ativo)
      VALUES ($1,$2,$3,$4,$5,$6,0,$7,1)`, [a.nome, a.apelido, a.email, hashSenha(senha), pin, a.papel, loja]);
    linhas.push(`${a.rotulo} (${a.papel})\n  E-mail: ${a.email}\n  Senha:  ${senha}\n  PIN:    ${pin}`);
  }
  await q("INSERT INTO auditoria(usuario_nome, acao, entidade, detalhe) VALUES ('sistema', 'iniciar_banco', 'usuarios', 'Banco novo com 3 acessos iniciais')");

  // Grava o arquivo ANTES do COMMIT: se o disco falhar, o banco continua vazio.
  const destino = process.env.BDE_INITIAL_ACCESS_PATH ?? join(root, "data", "acessos-iniciais.txt");
  mkdirSync(dirname(destino), { recursive: true });
  writeFileSync(destino,
    `Acessos iniciais - Banho de Encanto (${new Date().toISOString().slice(0, 10)})\n` +
    `Entre com cada um e troque a senha e o PIN em Configuracoes > Usuarios.\n` +
    `Guarde este arquivo em local seguro e apague-o depois de distribuir os acessos.\n\n` +
    linhas.join("\n\n") + "\n", { mode: 0o600 });
  await q("COMMIT");
  console.log(`3. Acessos criados: ${acessos.map((a) => a.rotulo).join(", ")}.`);
  console.log(`   Senhas e PINs gravados em ${destino} (nao vai para o Git).`);
  console.log("\nBanco novo pronto. Produtos, clientes e vendas comecam vazios.");
} catch (erro) {
  try { await q("ROLLBACK"); } catch { /* sem transacao */ }
  console.error("\nFALHOU: " + (erro?.message ?? erro));
  process.exitCode = 1;
} finally {
  db.release();
  await pool.end();
}
