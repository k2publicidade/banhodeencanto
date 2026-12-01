/**
 * Copia o banco do sistema (schema `banho_encanto`) de um PostgreSQL/Supabase
 * para outro - usado para trocar o sistema de conta do Supabase.
 *
 * Uso (as URIs ficam so no ambiente, nunca em arquivo):
 *   ORIGEM_DATABASE_URL=<conta antiga> DESTINO_DATABASE_URL=<conta nova> \
 *     node scripts/migrar-supabase.mjs              # simulacao: conta registros
 *   ... node scripts/migrar-supabase.mjs --confirmar  # copia de verdade
 *
 * Seguranca:
 *  - a origem e somente lida (transacao READ ONLY);
 *  - o destino recebe lib/schema-postgres.sql (idempotente) e precisa estar vazio
 *    (sem usuarios nem produtos), senao nada e gravado;
 *  - a copia inteira roda numa transacao: se uma tabela falhar, o destino volta vazio;
 *  - IDs preservados, sequencias avancadas e contagem conferida tabela a tabela.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { Pool } from "pg";

const SCHEMA = "banho_encanto";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const confirmar = process.argv.includes("--confirmar");

const origemUrl = process.env.ORIGEM_DATABASE_URL;
const destinoUrl = process.env.DESTINO_DATABASE_URL;
if (!origemUrl || !destinoUrl) {
  console.error("Defina ORIGEM_DATABASE_URL (conta antiga) e DESTINO_DATABASE_URL (conta nova).");
  process.exit(2);
}

function conectar(uri) {
  const url = new URL(uri);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (!local && !url.searchParams.has("sslmode")) url.searchParams.set("sslmode", "require");
  if (!local && !url.searchParams.has("uselibpqcompat")) url.searchParams.set("uselibpqcompat", "true");
  return {
    pool: new Pool({ connectionString: url.toString(), max: 1, connectionTimeoutMillis: 20000 }),
    host: url.host, usuario: decodeURIComponent(url.username), banco: url.pathname,
  };
}

const origem = conectar(origemUrl);
const destino = conectar(destinoUrl);
if (origem.host === destino.host && origem.usuario === destino.usuario && origem.banco === destino.banco) {
  console.error("Origem e destino apontam para o mesmo projeto Supabase. Confira as URIs.");
  process.exit(2);
}
console.log(`Origem : ${origem.usuario}@${origem.host}`);
console.log(`Destino: ${destino.usuario}@${destino.host}`);

const id = (nome) => `"${nome.replaceAll('"', '""')}"`;
const src = await origem.pool.connect();
const dst = await destino.pool.connect();

try {
  /* 1. Origem: leitura consistente */
  await src.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const temSchema = await src.query("SELECT 1 FROM information_schema.schemata WHERE schema_name = $1", [SCHEMA]);
  if (!temSchema.rowCount) throw new Error(`A origem nao tem o schema ${SCHEMA}.`);

  /* 2. Destino: schema do sistema (idempotente) */
  const schemaSql = readFileSync(join(root, "lib", "schema-postgres.sql"), "utf8");
  if (confirmar) {
    await dst.query(schemaSql);
    console.log("Schema aplicado no destino.");
  } else {
    const existe = await dst.query("SELECT 1 FROM information_schema.schemata WHERE schema_name = $1", [SCHEMA]);
    if (!existe.rowCount) console.log("Destino ainda sem o schema (sera criado com --confirmar).");
  }

  /* 3. Tabelas, colunas e ordem pelas chaves estrangeiras (de quem le o schema) */
  const catalogo = confirmar ? dst : src;
  const tabelas = (await catalogo.query(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = $1 AND table_type = 'BASE TABLE' ORDER BY table_name`,
    [SCHEMA])).rows.map((r) => r.table_name);
  const fks = (await catalogo.query(
    `SELECT c.conrelid::regclass::text filha, c.confrelid::regclass::text mae,
            (SELECT array_agg(a.attname::text) FROM pg_attribute a
              WHERE a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)) colunas
       FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
      WHERE c.contype = 'f' AND n.nspname = $1`, [SCHEMA])).rows
    .map((r) => ({ filha: r.filha.replace(/^.*\./, ""), mae: r.mae.replace(/^.*\./, ""), colunas: r.colunas }));

  const ordem = [];
  const pendentes = new Set(tabelas);
  while (pendentes.size) {
    const prontas = [...pendentes].filter((t) =>
      fks.every((f) => f.filha !== t || f.mae === t || !pendentes.has(f.mae)));
    if (!prontas.length) throw new Error("Ciclo de chaves estrangeiras entre: " + [...pendentes].join(", "));
    for (const t of prontas.sort()) { ordem.push(t); pendentes.delete(t); }
  }

  const colunasDe = async (cliente, tabela) => (await cliente.query(
    `SELECT column_name, is_generated, is_identity FROM information_schema.columns
      WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position`, [SCHEMA, tabela])).rows;

  /* 4. Destino precisa estar vazio */
  if (confirmar) {
    await dst.query("BEGIN");
    await dst.query(`SET LOCAL search_path = ${SCHEMA}, pg_catalog`);
    const ocupado = await dst.query("SELECT (SELECT COUNT(*) FROM usuarios)::int u, (SELECT COUNT(*) FROM produtos)::int p");
    if (ocupado.rows[0].u || ocupado.rows[0].p) {
      throw new Error("O destino ja tem usuarios ou produtos. Migracao interrompida para nao misturar dados.");
    }
  }

  /* 5. Copia */
  let total = 0;
  const conferencia = [];
  for (const tabela of ordem) {
    const existeOrigem = (await src.query(
      "SELECT 1 FROM information_schema.tables WHERE table_schema = $1 AND table_name = $2", [SCHEMA, tabela])).rowCount;
    if (!existeOrigem) { console.log(`${tabela}: ausente na origem (nada a copiar)`); continue; }

    const colsOrigem = new Set((await colunasDe(src, tabela)).map((c) => c.column_name));
    const colsDestino = confirmar ? await colunasDe(dst, tabela) : await colunasDe(src, tabela);
    const colunas = colsDestino
      .filter((c) => c.is_generated === "NEVER" && colsOrigem.has(c.column_name))
      .map((c) => c.column_name);
    const temId = colunas.includes("id");
    const linhas = (await src.query(
      `SELECT ${colunas.map(id).join(", ")} FROM ${SCHEMA}.${id(tabela)}${temId ? " ORDER BY id" : ""}`)).rows;

    if (!confirmar) {
      console.log(`${tabela}: ${linhas.length} registro(s)`);
      total += linhas.length;
      continue;
    }

    // Auto-referencia (ex.: categorias.pai_id): grava nulo e preenche depois.
    const autoRef = fks.filter((f) => f.filha === tabela && f.mae === tabela).flatMap((f) => f.colunas);
    const porLote = Math.max(1, Math.floor(30000 / Math.max(colunas.length, 1)));
    for (let i = 0; i < linhas.length; i += porLote) {
      const lote = linhas.slice(i, i + porLote);
      const valores = lote.flatMap((linha) => colunas.map((c) => (autoRef.includes(c) ? null : linha[c])));
      const tuplas = lote.map((_, li) =>
        `(${colunas.map((__, ci) => `$${li * colunas.length + ci + 1}`).join(",")})`).join(",");
      await dst.query(`INSERT INTO ${id(tabela)} (${colunas.map(id).join(",")}) VALUES ${tuplas}`, valores);
    }
    if (autoRef.length && temId) {
      for (const linha of linhas) {
        const sets = autoRef.filter((c) => linha[c] !== null);
        if (!sets.length) continue;
        await dst.query(
          `UPDATE ${id(tabela)} SET ${sets.map((c, i) => `${id(c)} = $${i + 1}`).join(", ")} WHERE id = $${sets.length + 1}`,
          [...sets.map((c) => linha[c]), linha.id]);
      }
    }
    // Avanca a sequencia/identity para o proximo id livre.
    if (temId && linhas.length) {
      const seq = (await dst.query("SELECT pg_get_serial_sequence($1, 'id') s", [`${SCHEMA}.${tabela}`])).rows[0]?.s;
      if (seq) await dst.query("SELECT setval($1, (SELECT MAX(id) FROM " + id(tabela) + "))", [seq]);
    }
    const n = (await dst.query(`SELECT COUNT(*)::int n FROM ${id(tabela)}`)).rows[0].n;
    if (n !== linhas.length) throw new Error(`${tabela}: origem ${linhas.length}, destino ${n}.`);
    conferencia.push(`${tabela}: ${n}`);
    total += n;
    console.log(`${tabela}: ${n} registro(s) copiado(s)`);
  }

  if (!confirmar) {
    console.log(`\nSimulacao: ${total} registros em ${ordem.length} tabelas. Nada foi gravado.`);
    console.log("Para copiar de verdade, rode de novo com --confirmar.");
  } else {
    await dst.query("COMMIT");
    console.log(`\nMigracao concluida: ${total} registros em ${conferencia.length} tabelas, contagens conferidas.`);
    console.log("Usuarios, senhas e PINs foram copiados como estavam: o acesso continua o mesmo.");
  }
} catch (erro) {
  try { await dst.query("ROLLBACK"); } catch { /* sem transacao aberta */ }
  console.error("\nFALHOU: " + (erro?.message ?? erro));
  console.error("Nada foi gravado no destino (transacao desfeita).");
  process.exitCode = 1;
} finally {
  try { await src.query("ROLLBACK"); } catch { /* idem */ }
  src.release();
  dst.release();
  await origem.pool.end();
  await destino.pool.end();
}
