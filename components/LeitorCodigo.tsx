"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { normalizarCodigo, problemaCodigo, tipoCodigo } from "@/lib/barcode";
import { verificarCodigo } from "@/app/actions/codigos";

/* ------------------------------------------------------------------ */
/* Leitura pela camera: BarcodeDetector nativo (Chrome/Android) e a    */
/* biblioteca ZXing quando o navegador nao tem (iPhone, Firefox).       */
/* ------------------------------------------------------------------ */

type Detector = { detect: (fonte: HTMLVideoElement) => Promise<{ rawValue: string }[]> };
type DetectorClasse = {
  new (opcoes?: { formats: string[] }): Detector;
  getSupportedFormats?: () => Promise<string[]>;
};

const FORMATOS = [
  "ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "code_93",
  "codabar", "itf", "qr_code", "data_matrix",
];

let audio: AudioContext | null = null;
function bipe() {
  try {
    const Ctx = window.AudioContext ?? (window as any).webkitAudioContext;
    if (!Ctx) return;
    audio ??= new Ctx();
    const osc = audio.createOscillator();
    const ganho = audio.createGain();
    osc.frequency.value = 1240;
    ganho.gain.value = 0.08;
    osc.connect(ganho).connect(audio.destination);
    osc.start();
    osc.stop(audio.currentTime + 0.09);
  } catch { /* som e opcional */ }
  try { navigator.vibrate?.(70); } catch { /* idem */ }
}

/**
 * Folha com a camera traseira aberta. Chama `onLido` a cada codigo valido
 * (o mesmo codigo nao repete por 2,5 s). Quem abriu decide se fecha.
 */
export function LeitorCamera({
  titulo = "Ler codigo",
  instrucao,
  onLido,
  onFechar,
  rodape,
}: {
  titulo?: string;
  instrucao?: ReactNode;
  onLido: (codigo: string) => void;
  onFechar: () => void;
  rodape?: ReactNode;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [estado, setEstado] = useState<"iniciando" | "lendo" | "erro">("iniciando");
  const [erro, setErro] = useState("");
  const [lanterna, setLanterna] = useState<null | boolean>(null);
  const [manual, setManual] = useState("");
  const trilha = useRef<MediaStreamTrack | null>(null);
  const ultimo = useRef({ codigo: "", quando: 0 });
  const onLidoRef = useRef(onLido);
  onLidoRef.current = onLido;

  const entregar = useCallback((bruto: string) => {
    const codigo = normalizarCodigo(bruto);
    if (!codigo || problemaCodigo(codigo)) return; // leitura parcial: espera a proxima
    const agora = Date.now();
    if (ultimo.current.codigo === codigo && agora - ultimo.current.quando < 2500) return;
    ultimo.current = { codigo, quando: agora };
    bipe();
    onLidoRef.current(codigo);
  }, []);

  useEffect(() => {
    let ativo = true;
    let stream: MediaStream | null = null;
    let parar: (() => void) | null = null;

    (async () => {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        throw new Error("A camera so funciona com o sistema aberto em HTTPS (ou localhost).");
      }
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
      });
      if (!ativo) return;
      const v = video.current!;
      v.srcObject = stream;
      v.setAttribute("playsinline", "true");
      await v.play();
      trilha.current = stream.getVideoTracks()[0] ?? null;
      const caps = (trilha.current?.getCapabilities?.() ?? {}) as { torch?: boolean };
      if (caps.torch) setLanterna(false);

      const Nativo = (window as any).BarcodeDetector as DetectorClasse | undefined;
      const suportados = Nativo?.getSupportedFormats ? await Nativo.getSupportedFormats().catch(() => []) : [];
      if (Nativo && suportados.includes("ean_13")) {
        const detector = new Nativo({ formats: FORMATOS.filter((f) => suportados.includes(f)) });
        let timer = 0;
        const ciclo = async () => {
          if (!ativo) return;
          try {
            if (v.readyState >= 2) {
              const achados = await detector.detect(v);
              for (const a of achados) entregar(a.rawValue);
            }
          } catch { /* quadro ruim, segue */ }
          timer = window.setTimeout(ciclo, 120);
        };
        ciclo();
        parar = () => window.clearTimeout(timer);
      } else {
        const { BrowserMultiFormatReader } = await import("@zxing/browser");
        const { DecodeHintType } = await import("@zxing/library");
        const dicas = new Map();
        dicas.set(DecodeHintType.TRY_HARDER, true);
        const leitor = new BrowserMultiFormatReader(dicas, { delayBetweenScanAttempts: 120 });
        if (!ativo) return;
        const controles = await leitor.decodeFromVideoElement(v, (resultado) => {
          if (resultado) entregar(resultado.getText());
        });
        parar = () => controles.stop();
      }
      if (ativo) setEstado("lendo");
    })().catch((e: any) => {
      if (!ativo) return;
      const nome = String(e?.name || "");
      setErro(
        nome === "NotAllowedError" ? "Permissao da camera negada. Libere a camera para este site nas configuracoes do navegador."
        : nome === "NotFoundError" ? "Nenhuma camera encontrada neste aparelho."
        : nome === "NotReadableError" ? "A camera esta em uso por outro aplicativo."
        : String(e?.message || "Nao foi possivel abrir a camera.")
      );
      setEstado("erro");
    });

    return () => {
      ativo = false;
      parar?.();
      stream?.getTracks().forEach((t) => t.stop());
      trilha.current = null;
    };
  }, [entregar]);

  async function alternarLanterna() {
    const t = trilha.current;
    if (!t || lanterna === null) return;
    try {
      await t.applyConstraints({ advanced: [{ torch: !lanterna } as any] });
      setLanterna(!lanterna);
    } catch { setLanterna(null); }
  }

  function enviarManual() {
    const c = normalizarCodigo(manual);
    if (!c) return;
    setManual("");
    onLidoRef.current(c);
  }

  return (
    <div className="folha-fundo" onClick={onFechar}>
      <div className="folha leitor-folha" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={titulo}>
        <div className="folha-puxador" />
        <div className="folha-topo">
          <strong>{titulo}</strong>
          {lanterna !== null ? (
            <button type="button" className="btn btn-sm btn-neutro" onClick={alternarLanterna} aria-pressed={lanterna}>
              {lanterna ? "Apagar luz" : "Lanterna"}
            </button>
          ) : null}
          <button type="button" className="btn btn-sm btn-neutro" onClick={onFechar}>Fechar</button>
        </div>
        {instrucao ? <div className="folha-aviso folha-aviso-info">{instrucao}</div> : null}
        <div className="folha-corpo">
          <div className="leitor-video">
            <video ref={video} muted playsInline autoPlay />
            {estado === "lendo" ? <div className="leitor-mira" aria-hidden="true" /> : null}
            {estado !== "lendo" ? (
              <div className="leitor-estado">
                {estado === "iniciando" ? "Abrindo a camera..." : erro}
              </div>
            ) : null}
          </div>
          <p style={{ fontSize: 12.5, color: "var(--color-creme-600)", margin: "8px 0 12px", textAlign: "center" }}>
            Aponte para o codigo de barras ou QR code. A leitura e automatica.
          </p>
          <div style={{ display: "flex", gap: 8 }}>
            <input
              value={manual}
              onChange={(e) => setManual(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); enviarManual(); } }}
              placeholder="Ou digite o codigo"
              inputMode="text"
              autoComplete="off"
              aria-label="Digitar codigo"
            />
            <button type="button" className="btn btn-neutro" onClick={enviarManual}>OK</button>
          </div>
        </div>
        {rodape ? <div className="folha-rodape">{rodape}</div> : null}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Campo de formulario com botao de camera e conferencia do codigo      */
/* ------------------------------------------------------------------ */

type Situacao = { tipo: "ok" | "erro" | "info"; texto: string } | null;

/**
 * Substitui o input de EAN nos formularios. Aceita:
 *  - camera do celular (botao "Ler"),
 *  - leitor USB/Bluetooth (o Enter do leitor nao envia o formulario),
 *  - digitacao.
 * Depois de cada leitura confere o digito verificador e se o codigo ja e de outro cadastro.
 */
export function CampoCodigoBarras({
  rotulo,
  nome,
  valor,
  placeholder,
  ajuda,
  variacaoId,
  produtoId,
}: {
  rotulo: string;
  nome: string;
  valor?: string | null;
  placeholder?: string;
  ajuda?: string;
  variacaoId?: number;
  produtoId?: number;
}) {
  const [codigo, setCodigo] = useState(valor ?? "");
  const [camera, setCamera] = useState(false);
  const [situacao, setSituacao] = useState<Situacao>(null);
  const consulta = useRef(0);

  const conferir = useCallback(async (bruto: string) => {
    const c = normalizarCodigo(bruto);
    const n = ++consulta.current;
    if (!c || c === (valor ?? "")) { setSituacao(null); return; }
    const local = problemaCodigo(c);
    if (local) { setSituacao({ tipo: "erro", texto: local }); return; }
    setSituacao({ tipo: "info", texto: "Conferindo..." });
    try {
      const r = await verificarCodigo(c, { variacaoId, produtoId });
      if (n !== consulta.current) return;
      setSituacao({ tipo: r.ok ? "ok" : "erro", texto: r.ok ? `${tipoCodigo(c)} - ${r.mensagem}` : r.mensagem });
    } catch {
      if (n === consulta.current) setSituacao(null);
    }
  }, [valor, variacaoId, produtoId]);

  function aoTeclar(e: KeyboardEvent<HTMLInputElement>) {
    // Leitores USB "digitam" o codigo e terminam com Enter: nao enviar o formulario.
    if (e.key === "Enter") {
      e.preventDefault();
      const c = normalizarCodigo(codigo);
      setCodigo(c);
      conferir(c);
      e.currentTarget.select(); // proxima leitura substitui o codigo
    }
  }

  return (
    <div style={{ minWidth: 0 }}>
      <label htmlFor={nome}>{rotulo}</label>
      <div style={{ display: "flex", gap: 6 }}>
        <input
          id={nome}
          name={nome}
          value={codigo}
          onChange={(e) => { setCodigo(e.target.value); setSituacao(null); }}
          onBlur={() => { const c = normalizarCodigo(codigo); setCodigo(c); conferir(c); }}
          onKeyDown={aoTeclar}
          placeholder={placeholder ?? "Bipe, leia ou digite"}
          autoComplete="off"
          inputMode="text"
          style={{ flex: 1, minWidth: 0 }}
        />
        <button
          type="button"
          className="btn btn-neutro"
          onClick={() => setCamera(true)}
          title="Ler com a camera"
          aria-label={`Ler ${rotulo.toLowerCase()} com a camera`}
          style={{ flexShrink: 0 }}
        >
          <IconeCamera /> Ler
        </button>
      </div>
      {situacao ? (
        <div role="status" style={{ fontSize: 11.5, marginTop: 4, fontWeight: 600, color: situacao.tipo === "ok" ? "#166b46" : situacao.tipo === "erro" ? "#9c2b2b" : "#8a5a12" }}>
          {situacao.texto}
        </div>
      ) : ajuda ? (
        <div style={{ fontSize: 11.5, color: "var(--color-creme-600)", marginTop: 4 }}>{ajuda}</div>
      ) : null}
      {camera ? (
        <LeitorCamera
          titulo={rotulo}
          onFechar={() => setCamera(false)}
          onLido={(c) => { setCodigo(c); setCamera(false); conferir(c); }}
        />
      ) : null}
    </div>
  );
}

export function IconeCamera() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ verticalAlign: "-3px" }}>
      <path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2" />
      <path d="M7 8v8M10 8v8M13 8v8M17 8v8" />
    </svg>
  );
}
