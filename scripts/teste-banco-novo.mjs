// Testa scripts/iniciar-banco-novo.mjs num PostgreSQL temporario (PGlite).
import assert from "node:assert/strict";
import { scryptSync } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { PGlite } from "@electric-sql/pglite";
import { createServer } from "pglite-server";

const engine = new PGlite();
await engine.waitReady;
const server = createServer(engine);
const pasta = await mkdtemp(join(tmpdir(), "bde-novo-"));
const arquivo = join(pasta, "acessos.txt");

function rodar(url) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["scripts/iniciar-banco-novo.mjs", "--confirmar"], {
      cwd: new URL("..", import.meta.url),
      env: { ...process.env, DATABASE_URL: url, BDE_INITIAL_ACCESS_PATH: arquivo },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let saida = "";
    child.stdout.on("data", (d) => { saida += d; });
    child.stderr.on("data", (d) => { saida += d; });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, saida }));
  });
}

try {
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const url = `postgresql://postgres:postgres@127.0.0.1:${server.address().port}/postgres?sslmode=disable`;

  const r = await rodar(url);
  assert.equal(r.code, 0, r.saida);
  const texto = await readFile(arquivo, "utf8");
  assert.doesNotMatch(r.saida, /Senha:|PIN:/, "a saida do terminal nao pode mostrar senha nem PIN");

  const q = async (sql) => (await engine.query(sql)).rows;
  const usuarios = await q("SELECT email, papel, senha_hash, pin, ativo, loja_id FROM banho_encanto.usuarios ORDER BY id");
  assert.deepEqual(usuarios.map((u) => u.papel), ["admin", "gerente", "operador"]);
  const pins = new Set();
  for (const u of usuarios) {
    const bloco = texto.slice(texto.indexOf(`E-mail: ${u.email}`));
    const senha = bloco.match(/Senha:\s+(\S+)/)[1];
    const pin = bloco.match(/PIN:\s+(\d{6})/)[1];
    const [salt, hash] = u.senha_hash.split(":");
    assert.equal(scryptSync(senha, salt, 64).toString("hex"), hash, `senha de ${u.papel} confere`);
    assert.equal(u.pin, pin);
    assert.equal(u.ativo, 1);
    pins.add(pin);
  }
  assert.equal(pins.size, 3, "PINs diferentes");

  const [contagem] = await q(`SELECT
    (SELECT COUNT(*) FROM banho_encanto.produtos)::int produtos,
    (SELECT COUNT(*) FROM banho_encanto.clientes)::int clientes,
    (SELECT COUNT(*) FROM banho_encanto.lojas WHERE padrao = 1)::int loja_padrao,
    (SELECT COUNT(*) FROM banho_encanto.lojas WHERE eh_deposito = 1)::int galpao,
    (SELECT COUNT(*) FROM banho_encanto.formas_pagamento)::int formas,
    (SELECT COUNT(*) FROM banho_encanto.categorias WHERE pai_id IS NOT NULL)::int subcategorias,
    (SELECT COUNT(*) FROM banho_encanto.cores)::int cores`);
  assert.deepEqual(contagem, { produtos: 0, clientes: 0, loja_padrao: 1, galpao: 1, formas: 5, subcategorias: 23, cores: 20 });

  const segunda = await rodar(url);
  assert.notEqual(segunda.code, 0);
  assert.match(segunda.saida, /ja tem 3 usuario/);
  const [n] = await q("SELECT COUNT(*)::int n FROM banho_encanto.usuarios");
  assert.equal(n.n, 3, "segunda execucao nao altera nada");

  console.log("BANCO NOVO OK: schema, dados de apoio, 3 acessos com senha/PIN conferidos e reexecucao recusada.");
} finally {
  if (server.listening) await new Promise((r) => server.close(r));
  await engine.close();
  await rm(pasta, { recursive: true, force: true });
}
