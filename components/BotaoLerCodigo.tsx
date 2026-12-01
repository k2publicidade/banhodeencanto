"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { localizarCodigo } from "@/app/actions/codigos";
import { LeitorCamera, IconeCamera } from "@/components/LeitorCodigo";
import { problemaCodigo } from "@/lib/barcode";

/**
 * Le um codigo pela camera e abre o cadastro dele. Se ninguem usa o codigo,
 * leva ao cadastro de produto novo com o codigo ja preenchido.
 */
export default function BotaoLerCodigo() {
  const router = useRouter();
  const [aberto, setAberto] = useState(false);
  const [aviso, setAviso] = useState("");

  async function aoLer(codigo: string) {
    const problema = problemaCodigo(codigo);
    if (problema) { setAviso(problema); return; }
    setAviso("Procurando " + codigo + "...");
    try {
      const achado = await localizarCodigo(codigo);
      setAberto(false);
      setAviso("");
      if (!achado) router.push(`/produtos/novo?ean=${encodeURIComponent(codigo)}`);
      else if (achado.tipo === "variacao") router.push(`/produtos/${achado.produto_id}/variacao/${achado.variacao_id}`);
      else router.push(`/produtos/${achado.produto_id}`);
    } catch {
      setAviso("Sem conexao com o servidor. Tente de novo.");
    }
  }

  return (
    <>
      <button type="button" className="btn btn-neutro" onClick={() => { setAviso(""); setAberto(true); }}>
        <IconeCamera /> Ler codigo
      </button>
      {aberto ? (
        <LeitorCamera
          titulo="Ler codigo do produto"
          instrucao={aviso || "Se o codigo ja estiver cadastrado, abre o SKU. Se nao, comeca um produto novo com ele."}
          onLido={aoLer}
          onFechar={() => setAberto(false)}
        />
      ) : null}
    </>
  );
}
