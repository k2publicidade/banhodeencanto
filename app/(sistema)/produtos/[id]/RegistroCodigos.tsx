"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { registrarCodigoVariacao } from "@/app/actions/codigos";
import { LeitorCamera, IconeCamera } from "@/components/LeitorCodigo";
import { normalizarCodigo, problemaCodigo, tipoCodigo } from "@/lib/barcode";

type Item = { id: number; sku: string; descricao: string; ean: string | null };
type Retorno = { tipo: "ok" | "erro"; texto: string };

const interno = (ean: string | null) => !ean || /^2\d{12}$/.test(ean);

/**
 * Registro dos codigos de barras das variacoes por leitura:
 *  - leitor USB/Bluetooth: bipa no campo e o cursor pula para o proximo SKU;
 *  - camera do celular: "Ler em sequencia" percorre os SKUs sem codigo do fabricante.
 */
export default function RegistroCodigos({ itens }: { itens: Item[] }) {
  const router = useRouter();
  const [aberto, setAberto] = useState(false);
  const [codigos, setCodigos] = useState<Record<number, string>>(() =>
    Object.fromEntries(itens.map((i) => [i.id, i.ean ?? ""])));
  const [salvos, setSalvos] = useState<Record<number, string | null>>(() =>
    Object.fromEntries(itens.map((i) => [i.id, i.ean])));
  const [retornos, setRetornos] = useState<Record<number, Retorno>>({});
  const [ocupado, setOcupado] = useState<number | null>(null);
  const [camera, setCamera] = useState<{ indice: number; sequencia: boolean } | null>(null);
  const [avisoCamera, setAvisoCamera] = useState<Retorno | null>(null);
  const campos = useRef<Record<number, HTMLInputElement | null>>({});

  const pendentes = itens.filter((i) => interno(salvos[i.id]));

  async function salvar(item: Item, bruto: string): Promise<Retorno | null> {
    const codigo = normalizarCodigo(bruto);
    setCodigos((c) => ({ ...c, [item.id]: codigo }));
    if (!codigo) return null;
    let ret: Retorno;
    const problema = problemaCodigo(codigo);
    if (problema) {
      ret = { tipo: "erro", texto: problema };
    } else if (codigo === salvos[item.id]) {
      ret = { tipo: "ok", texto: "Ja registrado." };
    } else {
      setOcupado(item.id);
      try {
        const r = await registrarCodigoVariacao(item.id, codigo);
        if (r.ok) {
          setSalvos((s) => ({ ...s, [item.id]: codigo }));
          ret = { tipo: "ok", texto: `${tipoCodigo(codigo)} registrado${r.adicional ? ` (etiqueta antiga ${r.adicional} continua valendo)` : ""}.` };
          router.refresh();
        } else {
          ret = { tipo: "erro", texto: r.erro || "Falha ao registrar." };
        }
      } catch {
        ret = { tipo: "erro", texto: "Sem conexao com o servidor. Tente de novo." };
      } finally {
        setOcupado(null);
      }
    }
    setRetornos((x) => ({ ...x, [item.id]: ret }));
    return ret;
  }

  async function aoBipar(indice: number) {
    const item = itens[indice];
    const ret = await salvar(item, codigos[item.id] ?? "");
    if (ret?.tipo === "ok") {
      const proximo = itens[indice + 1];
      if (proximo) campos.current[proximo.id]?.focus();
    } else {
      // Seleciona o texto recusado: a proxima leitura substitui em vez de emendar.
      campos.current[item.id]?.select();
    }
  }

  function proximoPendente(depoisDe: number): number {
    for (let i = depoisDe + 1; i < itens.length; i++) if (interno(salvos[itens[i].id])) return i;
    return -1;
  }

  const processando = useRef(false);
  async function aoLerCamera(codigo: string) {
    if (!camera || processando.current) return;
    processando.current = true;
    const item = itens[camera.indice];
    let ret: Retorno | null;
    try { ret = await salvar(item, codigo); } finally { processando.current = false; }
    if (ret?.tipo !== "ok") {
      setAvisoCamera({ tipo: "erro", texto: `${item.sku}: ${ret?.texto ?? "codigo recusado"}` });
      return;
    }
    if (!camera.sequencia) { setCamera(null); return; }
    const seguinte = proximoPendente(camera.indice);
    setAvisoCamera({ tipo: "ok", texto: `${item.sku}: ${codigo} registrado.` });
    if (seguinte < 0) {
      setCamera(null);
      setAvisoCamera(null);
    } else {
      setCamera({ indice: seguinte, sequencia: true });
    }
  }

  if (!aberto) {
    return (
      <div className="card" style={{ padding: 14, display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", marginBottom: 16 }}>
        <div style={{ flex: "1 1 260px", minWidth: 0 }}>
          <strong style={{ display: "block" }}>Registrar codigos de barras por leitura</strong>
          <span style={{ fontSize: 12.5, color: "var(--color-creme-600)" }}>
            {pendentes.length
              ? `${pendentes.length} de ${itens.length} SKU(s) ainda com codigo interno. Use a camera do celular ou o leitor USB.`
              : `Todos os ${itens.length} SKU(s) ja tem codigo do fabricante.`}
          </span>
        </div>
        <button type="button" className="btn btn-ouro" onClick={() => setAberto(true)}>
          <IconeCamera /> Registrar codigos
        </button>
      </div>
    );
  }

  return (
    <div className="card" style={{ padding: 14, marginBottom: 16 }}>
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 10 }}>
        <div style={{ flex: "1 1 260px", minWidth: 0 }}>
          <strong style={{ display: "block" }}>Registrar codigos de barras</strong>
          <span style={{ fontSize: 12.5, color: "var(--color-creme-600)" }}>
            Leitor USB: clique no primeiro campo e va bipando, o cursor desce sozinho. Celular: &quot;Ler em sequencia&quot;.
          </span>
        </div>
        <button
          type="button"
          className="btn btn-primario"
          disabled={!pendentes.length}
          onClick={() => { setAvisoCamera(null); setCamera({ indice: itens.indexOf(pendentes[0]), sequencia: true }); }}
        >
          <IconeCamera /> Ler em sequencia ({pendentes.length})
        </button>
        <button type="button" className="btn btn-neutro" onClick={() => setAberto(false)}>Fechar</button>
      </div>

      <div style={{ display: "grid", gap: 8 }}>
        {itens.map((item, indice) => {
          const ret = retornos[item.id];
          const salvo = salvos[item.id];
          return (
            <div key={item.id} style={{ border: "1px solid var(--color-creme-300)", borderRadius: 11, padding: 10 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 13, marginBottom: 6 }}>
                <span style={{ minWidth: 0 }}>
                  <strong>{item.sku}</strong> <span style={{ color: "var(--color-creme-600)" }}>{item.descricao}</span>
                </span>
                <span style={{ fontSize: 11.5, fontWeight: 600, color: interno(salvo) ? "#8a5a12" : "#166b46", whiteSpace: "nowrap" }}>
                  {interno(salvo) ? (salvo ? "codigo interno" : "sem codigo") : "fabricante"}
                </span>
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                <input
                  ref={(el) => { campos.current[item.id] = el; }}
                  value={codigos[item.id] ?? ""}
                  onChange={(e) => setCodigos((c) => ({ ...c, [item.id]: e.target.value }))}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); aoBipar(indice); } }}
                  onFocus={(e) => e.target.select()}
                  placeholder="Bipe ou digite e tecle Enter"
                  autoComplete="off"
                  aria-label={`Codigo de barras do SKU ${item.sku}`}
                  readOnly={ocupado === item.id}
                  style={{ flex: 1, minWidth: 0 }}
                />
                <button type="button" className="btn btn-neutro" disabled={ocupado === item.id} onClick={() => aoBipar(indice)}>
                  Salvar
                </button>
                <button
                  type="button"
                  className="btn btn-neutro"
                  aria-label={`Ler codigo do SKU ${item.sku} com a camera`}
                  onClick={() => { setAvisoCamera(null); setCamera({ indice, sequencia: false }); }}
                >
                  <IconeCamera />
                </button>
              </div>
              {ret ? (
                <div role="status" style={{ fontSize: 11.5, marginTop: 4, fontWeight: 600, color: ret.tipo === "ok" ? "#166b46" : "#9c2b2b" }}>
                  {ret.texto}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      {camera ? (
        <LeitorCamera
          key={camera.sequencia ? "sequencia" : `um-${camera.indice}`}
          titulo={`SKU ${itens[camera.indice].sku}`}
          instrucao={
            <>
              {avisoCamera ? (
                <span style={{ display: "block", color: avisoCamera.tipo === "ok" ? "#166b46" : "#9c2b2b" }}>{avisoCamera.texto}</span>
              ) : null}
              Leia o codigo de: <strong>{itens[camera.indice].descricao || itens[camera.indice].sku}</strong>
            </>
          }
          onLido={aoLerCamera}
          onFechar={() => { setCamera(null); setAvisoCamera(null); }}
          rodape={camera.sequencia ? (
            <>
              <span style={{ flex: 1, alignSelf: "center", fontSize: 13 }}>
                {itens.filter((i) => interno(salvos[i.id])).length} pendente(s)
              </span>
              <button
                type="button"
                className="btn btn-neutro"
                onClick={() => {
                  const s = proximoPendente(camera.indice);
                  setAvisoCamera(null);
                  if (s < 0) setCamera(null); else setCamera({ indice: s, sequencia: true });
                }}
              >
                Pular este SKU
              </button>
            </>
          ) : undefined}
        />
      ) : null}
    </div>
  );
}
