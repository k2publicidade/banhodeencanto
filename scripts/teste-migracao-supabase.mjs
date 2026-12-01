// Testa scripts/migrar-supabase.mjs entre dois PostgreSQL temporarios (PGlite):
// a "conta antiga" com dados e a "conta nova" vazia.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { PGlite } from "@electric-sql/pglite";
import { createServer } from "pglite-server";

async function subir() {
  const engine = new PGlite();
  await engine.waitReady;
  const server = createServer(engine);
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const { port } = server.address();
  return { engine, server, url: `postgresql://postgres:postgres@127.0.0.1:${port}/postgres?sslmode=disable` };
}

function migrar(origem, destino, ...args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["scripts/migrar-supabase.mjs", ...args], {
      cwd: new URL("..", import.meta.url),
      env: { ...process.env, ORIGEM_DATABASE_URL: origem, DESTINO_DATABASE_URL: destino },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let saida = "";
    child.stdout.on("data", (d) => { saida += d; });
    child.stderr.on("data", (d) => { saida += d; });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, saida }));
  });
}

const antiga = await subir();
const nova = await subir();
try {
  const schema = await readFile(new URL("../lib/schema-postgres.sql", import.meta.url), "utf8");
  await antiga.engine.exec(schema);
  await antiga.engine.exec(`
    SET search_path = banho_encanto;
    INSERT INTO lojas(id, nome, padrao) VALUES (1, 'Loja', 1), (5, 'Galpao', 0);
    INSERT INTO usuarios(id, nome, email, senha_hash, pin, papel, loja_id) VALUES (3, 'Admin', 'a@b.c', 'sal:hash', '1234', 'admin', 1);
    -- filho com id menor que o pai: exige a gravacao em duas etapas
    INSERT INTO categorias(id, nome, pai_id) VALUES (10, 'Tranca', NULL);
    INSERT INTO categorias(id, nome, pai_id) VALUES (2, 'Jumbo', 10);
    INSERT INTO produtos(id, nome, sku, categoria_id, subcategoria_id) VALUES (7, 'Jumbo Ultra', 'BDE-001', 10, 2);
    INSERT INTO variacoes(id, produto_id, sku, ean, codigo_barras_adicional, custo_medio, preco_venda)
      VALUES (40, 7, 'BDE-001-1B', '7891234567895', '2001000000015', 10.5, 24.9);
    INSERT INTO estoque(variacao_id, loja_id, quantidade) VALUES (40, 1, 12), (40, 5, 30);
    INSERT INTO sequencias(nome, ultimo) VALUES ('venda', 57);
  `);

  // Simulacao nao grava nada.
  const simulacao = await migrar(antiga.url, nova.url);
  assert.equal(simulacao.code, 0, simulacao.saida);
  assert.match(simulacao.saida, /Simulacao/);
  const semSchema = await nova.engine.query("SELECT 1 FROM information_schema.schemata WHERE schema_name = 'banho_encanto'");
  assert.equal(semSchema.rows.length, 0, "a simulacao nao deve criar nada no destino");

  // Copia real.
  const copia = await migrar(antiga.url, nova.url, "--confirmar");
  assert.equal(copia.code, 0, copia.saida);
  assert.match(copia.saida, /Migracao concluida/);

  const q = async (sql) => (await nova.engine.query(sql)).rows;
  for (const t of ["lojas", "usuarios", "categorias", "produtos", "variacoes", "estoque", "sequencias"]) {
    const [a] = (await antiga.engine.query(`SELECT COUNT(*)::int n FROM banho_encanto.${t}`)).rows;
    const [b] = await q(`SELECT COUNT(*)::int n FROM banho_encanto.${t}`);
    assert.equal(b.n, a.n, `contagem de ${t}`);
  }
  const [cat] = await q("SELECT pai_id FROM banho_encanto.categorias WHERE id = 2");
  assert.equal(cat.pai_id, 10, "auto-referencia preservada");
  const [v] = await q("SELECT ean, codigo_barras_adicional, margem_valor::float m FROM banho_encanto.variacoes WHERE id = 40");
  assert.deepEqual([v.ean, v.codigo_barras_adicional, Math.round(v.m * 100)], ["7891234567895", "2001000000015", 1440]);
  const [u] = await q("SELECT senha_hash, pin FROM banho_encanto.usuarios WHERE id = 3");
  assert.deepEqual([u.senha_hash, u.pin], ["sal:hash", "1234"], "acesso copiado sem mudar");
  const [novaLoja] = await q("INSERT INTO banho_encanto.lojas(nome) VALUES ('Nova') RETURNING id");
  assert.equal(novaLoja.id, 6, "identity avancada depois do maior id");

  // Segunda execucao recusa: destino ja tem dados.
  const repetida = await migrar(antiga.url, nova.url, "--confirmar");
  assert.notEqual(repetida.code, 0);
  assert.match(repetida.saida, /ja tem usuarios ou produtos/);

  // Mesma URI dos dois lados e recusada.
  const mesma = await migrar(antiga.url, antiga.url);
  assert.notEqual(mesma.code, 0);

  console.log("MIGRACAO ENTRE CONTAS OK: dados, ids, auto-referencia, colunas geradas e sequencias conferidos.");
} finally {
  for (const s of [antiga, nova]) {
    if (s.server.listening) await new Promise((r) => s.server.close(r));
    await s.engine.close();
  }
}
