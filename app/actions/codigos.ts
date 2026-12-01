"use server";

import { revalidatePath } from "next/cache";
import { one, run, tx, auditar } from "@/lib/db";
import { exigir } from "@/lib/auth";
import { normalizarCodigo, problemaCodigo } from "@/lib/barcode";

/* ------------------------------------------------------------------ */
/* Leitura de codigos (camera do celular, leitor USB ou digitacao)     */
/* ------------------------------------------------------------------ */

export type CodigoEncontrado =
  | { tipo: "variacao"; produto_id: number; variacao_id: number; sku: string; produto: string; campo: string }
  | { tipo: "produto"; produto_id: number; produto: string; campo: string };

/**
 * Procura quem ja usa um codigo: EAN ou codigo adicional de variacao, SKU,
 * codigo interno ou EAN do produto-pai.
 */
async function procurar(codigo: string): Promise<CodigoEncontrado | null> {
  const maiusculo = codigo.toUpperCase();
  const v = await one<{ variacao_id: number; produto_id: number; sku: string; produto: string; campo: string }>(
    `SELECT v.id variacao_id, v.produto_id, v.sku, p.nome produto,
            CASE WHEN v.ean = ? THEN 'ean'
                 WHEN v.codigo_barras_adicional = ? THEN 'codigo_barras_adicional'
                 WHEN UPPER(v.sku) = ? THEN 'sku'
                 ELSE 'codigo_interno' END campo
       FROM variacoes v JOIN produtos p ON p.id = v.produto_id
      WHERE v.ean = ? OR v.codigo_barras_adicional = ? OR UPPER(v.sku) = ? OR UPPER(v.codigo_interno) = ?
      ORDER BY CASE WHEN v.ean = ? THEN 0 WHEN v.codigo_barras_adicional = ? THEN 1 ELSE 2 END
      LIMIT 1`,
    codigo, codigo, maiusculo, codigo, codigo, maiusculo, maiusculo, codigo, codigo
  );
  if (v) return { tipo: "variacao", ...v };
  const p = await one<{ produto_id: number; produto: string; campo: string }>(
    `SELECT id produto_id, nome produto, CASE WHEN ean = ? THEN 'ean' ELSE 'sku' END campo
       FROM produtos WHERE ean = ? OR UPPER(sku) = ? LIMIT 1`,
    codigo, codigo, maiusculo
  );
  return p ? { tipo: "produto", ...p } : null;
}

/** Localiza o produto/SKU de um codigo lido. Usado pela busca por leitura em /produtos. */
export async function localizarCodigo(bruto: string): Promise<CodigoEncontrado | null> {
  await exigir();
  const codigo = normalizarCodigo(bruto);
  if (!codigo) return null;
  return procurar(codigo);
}

/**
 * Confere um codigo antes de gravar: formato (digito verificador do EAN) e se
 * ja pertence a outro cadastro. `variacaoId`/`produtoId` indicam o dono atual,
 * que nao conta como conflito.
 */
export async function verificarCodigo(
  bruto: string,
  dono?: { variacaoId?: number | null; produtoId?: number | null }
): Promise<{ ok: boolean; codigo: string; mensagem: string }> {
  await exigir();
  const codigo = normalizarCodigo(bruto);
  if (!codigo) return { ok: false, codigo, mensagem: "Codigo vazio." };
  const problema = problemaCodigo(codigo);
  if (problema) return { ok: false, codigo, mensagem: problema };
  const achado = await procurar(codigo);
  const proprio = achado && (
    (achado.tipo === "variacao" && dono?.variacaoId && achado.variacao_id === dono.variacaoId) ||
    (achado.tipo === "produto" && dono?.produtoId && achado.produto_id === dono.produtoId)
  );
  if (achado && !proprio) {
    const onde = achado.tipo === "variacao" ? `SKU ${achado.sku} (${achado.produto})` : `produto ${achado.produto}`;
    return { ok: false, codigo, mensagem: `Ja cadastrado em ${onde}.` };
  }
  return { ok: true, codigo, mensagem: proprio ? "Codigo ja e deste cadastro." : "Codigo livre para cadastro." };
}

/**
 * Grava o codigo lido como EAN da variacao. Se a variacao ainda usava o EAN
 * interno gerado pelo sistema (faixa 200), ele passa para o codigo adicional
 * para as etiquetas ja impressas continuarem funcionando no PDV.
 */
export async function registrarCodigoVariacao(
  variacaoId: number,
  bruto: string
): Promise<{ ok: boolean; erro?: string; codigo?: string; adicional?: string | null }> {
  const u = await exigir();
  const codigo = normalizarCodigo(bruto);
  const id = Number(variacaoId);
  if (!id) return { ok: false, erro: "Variacao nao informada." };
  if (!codigo) return { ok: false, erro: "Codigo vazio." };
  const problema = problemaCodigo(codigo);
  if (problema) return { ok: false, erro: problema };

  let produtoId = 0;
  let adicional: string | null = null;
  try {
    await tx(async () => {
      const atual = await one<{ produto_id: number; sku: string; ean: string | null; codigo_barras_adicional: string | null }>(
        "SELECT produto_id, sku, ean, codigo_barras_adicional FROM variacoes WHERE id = ? FOR UPDATE", id);
      if (!atual) throw new Error("Variacao nao encontrada.");
      produtoId = atual.produto_id;
      adicional = atual.codigo_barras_adicional;
      if (atual.ean === codigo) return;

      const achado = await procurar(codigo);
      if (achado && !(achado.tipo === "variacao" && achado.variacao_id === id)) {
        const onde = achado.tipo === "variacao" ? `SKU ${achado.sku} (${achado.produto})` : `produto ${achado.produto}`;
        throw new Error(`Codigo ${codigo} ja cadastrado em ${onde}.`);
      }

      const eanInterno = atual.ean && /^2\d{12}$/.test(atual.ean) ? atual.ean : null;
      if (eanInterno && !atual.codigo_barras_adicional) adicional = eanInterno;
      if (atual.codigo_barras_adicional === codigo) adicional = null;

      await run("UPDATE variacoes SET ean = ?, codigo_barras_adicional = ? WHERE id = ?", codigo, adicional, id);
      await auditar({
        usuario_id: u.id, usuario_nome: u.nome, acao: "registrar_codigo", entidade: "variacoes", entidade_id: id,
        detalhe: `${atual.sku}: ${atual.ean ?? "(sem codigo)"} -> ${codigo}`,
      });
    });
  } catch (e: any) {
    if (e?.code === "23505") return { ok: false, erro: "Codigo ja usado em outra variacao." };
    return { ok: false, erro: String(e?.message || "Falha ao registrar o codigo.") };
  }
  revalidatePath(`/produtos/${produtoId}`);
  revalidatePath("/produtos");
  return { ok: true, codigo, adicional };
}
