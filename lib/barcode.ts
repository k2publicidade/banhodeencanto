/* ------------------------------------------------------------------ */
/* Codigo de barras EAN-13: validacao, verificacao e geracao           */
/* ------------------------------------------------------------------ */

/** Digito verificador do EAN-13 (pesos 1,3 alternados) */
export function digitoEAN13(doze: string): string {
  const d = doze.replace(/\D/g, "").padStart(12, "0").slice(0, 12);
  let soma = 0;
  for (let i = 0; i < 12; i++) soma += Number(d[i]) * (i % 2 === 0 ? 1 : 3);
  const resto = soma % 10;
  return String(resto === 0 ? 0 : 10 - resto);
}

export function ean13Valido(codigo: string | null | undefined): boolean {
  if (!codigo) return false;
  const c = String(codigo).replace(/\D/g, "");
  if (c.length !== 13) return false;
  return digitoEAN13(c.slice(0, 12)) === c[12];
}

export function geraEAN13(base12: string): string {
  const b = base12.replace(/\D/g, "").padStart(12, "0").slice(0, 12);
  return b + digitoEAN13(b);
}

/**
 * Gera um EAN-13 interno com prefixo 200-299 (faixa de uso interno/restrito),
 * evitando colisao com EANs de fabricante.
 */
export function ean13Interno(sequencial: number): string {
  const base = "200" + String(sequencial).padStart(9, "0");
  return geraEAN13(base);
}

/* ------------------------------------------------------------------ */
/* Codigos lidos por camera (codigo de barras ou QR) e leitor USB       */
/* ------------------------------------------------------------------ */

/** Digito verificador GTIN (EAN-8, UPC-A, EAN-13, GTIN-14): pesos 3,1 a partir da direita */
export function gtinValido(codigo: string): boolean {
  if (!/^\d{8}$|^\d{12,14}$/.test(codigo)) return false;
  const corpo = codigo.slice(0, -1);
  let soma = 0;
  for (let i = 0; i < corpo.length; i++) {
    soma += Number(corpo[corpo.length - 1 - i]) * (i % 2 === 0 ? 3 : 1);
  }
  return (10 - (soma % 10)) % 10 === Number(codigo[codigo.length - 1]);
}

/**
 * Limpa o que veio do leitor: tira quebras de linha/caracteres de controle que
 * alguns leitores enviam e, se for numerico, os espacos e hifens.
 */
export function normalizarCodigo(bruto: string | null | undefined): string {
  const s = String(bruto ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return /^[\d\s.-]+$/.test(s) ? s.replace(/[\s.-]/g, "") : s;
}

/** Retorna o motivo para recusar o codigo, ou null se ele pode ser gravado. */
export function problemaCodigo(codigo: string): string | null {
  if (!codigo) return "Codigo vazio.";
  if (codigo.length > 120) return "Codigo longo demais (maximo de 120 caracteres).";
  if (/^\d+$/.test(codigo) && [8, 12, 13, 14].includes(codigo.length) && !gtinValido(codigo)) {
    return `Digito verificador invalido para ${codigo.length === 13 ? "EAN-13" : codigo.length === 8 ? "EAN-8" : codigo.length === 12 ? "UPC-A" : "GTIN-14"}. Leia de novo.`;
  }
  return null;
}

/** Nome do formato, para mostrar ao usuario depois da leitura. */
export function tipoCodigo(codigo: string): string {
  if (/^\d{13}$/.test(codigo)) return /^2\d{12}$/.test(codigo) ? "EAN-13 interno" : "EAN-13";
  if (/^\d{8}$/.test(codigo)) return "EAN-8";
  if (/^\d{12}$/.test(codigo)) return "UPC-A";
  if (/^\d{14}$/.test(codigo)) return "GTIN-14";
  return "codigo";
}

/** Codigo interno legivel: COD-000123 */
export function codigoInterno(id: number): string {
  return "COD-" + String(id).padStart(6, "0");
}

/* ------------------------------------------------------------------ */
/* Desenho das barras (para etiqueta / cupom)                          */
/* ------------------------------------------------------------------ */

const L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
const G = ["0100111", "0110011", "0011011", "0100001", "0011101", "0111001", "0000101", "0010001", "0001001", "0010111"];
const R = ["1110010", "1100110", "1101100", "1000010", "1011100", "1001110", "1010000", "1000100", "1001000", "1110100"];
const PARIDADE = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];

/** Retorna o padrao de bits do EAN-13 (95 modulos) para desenhar */
export function barrasEAN13(codigo: string): string {
  const c = codigo.replace(/\D/g, "").padStart(13, "0").slice(0, 13);
  const p = PARIDADE[Number(c[0])];
  let bits = "101";
  for (let i = 1; i <= 6; i++) bits += (p[i - 1] === "L" ? L : G)[Number(c[i])];
  bits += "01010";
  for (let i = 7; i <= 12; i++) bits += R[Number(c[i])];
  bits += "101";
  return bits;
}
