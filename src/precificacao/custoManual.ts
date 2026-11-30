/**
 * Custo manual da formação de preço (etapa 3) — FUNÇÕES PURAS (sem banco, sem Omie).
 * Spec: `docs/precificacao.md`, seção "Custo manual".
 *
 * - Dois tipos de valor, escolhidos pelo operador (decisão de 30/11/2026):
 *   - `LIQUIDO` — "Custo líquido (igual ao custo médio do Omie)": entra como está, sem tirar
 *     créditos; não leva dados fiscais da compra (UF, PTA, importada, tipo de fornecedor e IPI ficam `null`);
 *   - `NOTA` — "Valor da nota, com impostos": junto dos dados fiscais da compra (UF do fornecedor,
 *     fornecedor de MG com PTA, mercadoria importada, tipo de fornecedor e IPI %), e os créditos
 *     de IPI e PIS/COFINS saem pelas regras de "Impostos na compra". Registro antigo = `NOTA`.
 * - O valor é obrigatório na gravação (decisão de 26/11/2026: não há mais item "estimado";
 *   o custo do Omie já vem líquido). Registro antigo com `valor = null` vale como "sem custo manual".
 * - Prioridade: manual desta simulação > manual salvo > Omie > sem custo. Manual salvo diferente do
 *   Omie: valem os dois na tela (aviso azul) e, até o operador escolher, vale o manual.
 * - Não há mais custo manual de GGF (decisão de 2026-11-25: sem GGF separado).
 *
 * Unidades: na API e no banco o IPI é em PONTOS (12 = 12%); o cálculo usa FRAÇÃO.
 * Validação ESTRITA: chave desconhecida, tipo errado ou combinação incoerente → `ErroValidacao`
 * (400). Nunca "melhor esforço".
 */

import { ErroValidacao } from '../validacao.js';
import type { Aviso } from './avisos.js';
import {
  aliquotaIcmsCompra,
  aliquotaIpiCompraSemNota,
  creditosDaCompra,
  decomporValorNota,
  validarUf,
  type ItemCusto,
  type ParametrosIcmsCompra,
  type TipoFornecedor,
  type Uf,
} from './calculo.js';

export const TIPOS_FORNECEDOR_VALIDOS: readonly TipoFornecedor[] = ['INDUSTRIA_NORMAL', 'SIMPLES_NACIONAL', 'COMERCIO'];

/** Dados fiscais da compra informados pelo operador com o custo manual. */
export interface DadosFiscaisCompra {
  ufFornecedor: Uf;
  /** Só MG; fora de MG é sempre `false`. */
  diferimentoPta: boolean;
  /** Só fora de MG; em MG é sempre `false`. */
  mercadoriaImportada: boolean;
  tipoFornecedor: TipoFornecedor;
  /**
   * IPI da compra em PONTOS. `null` = não informado: indústria normal usa a alíquota do NCM no
   * cadastro do Omie; comércio/distribuidor usa 0. Simples Nacional é sempre 0.
   */
  ipiPercentual: number | null;
}

/** `LIQUIDO` = custo líquido, como o custo médio do Omie; `NOTA` = valor da nota, com impostos. */
export type TipoValorCusto = 'LIQUIDO' | 'NOTA';
export const TIPOS_VALOR_CUSTO: readonly TipoValorCusto[] = ['LIQUIDO', 'NOTA'];

interface CustoManualComum {
  /** Código do componente (maiúsculas). */
  codigo: string;
  /** Valor unitário (líquido ou da nota, conforme `tipoValor`). `null` só em registro antigo (= sem custo manual). */
  valor: number | null;
}

/** Valor da nota, COM impostos, e os dados fiscais da compra para tirar os créditos. */
export interface CustoManualNota extends CustoManualComum, DadosFiscaisCompra {
  tipoValor: 'NOTA';
}

/** Custo líquido (igual ao custo médio do Omie): sem dados fiscais da compra, sem crédito. */
export interface CustoManualLiquido extends CustoManualComum {
  tipoValor: 'LIQUIDO';
  ufFornecedor: null;
  diferimentoPta: null;
  mercadoriaImportada: null;
  tipoFornecedor: null;
  ipiPercentual: null;
}

export type CustoManual = CustoManualNota | CustoManualLiquido;

/** Os dados fiscais da compra de um custo manual (`null` no custo líquido). */
export function dadosFiscaisDoCusto(m: CustoManual): DadosFiscaisCompra | null {
  if (m.tipoValor === 'LIQUIDO') return null;
  return { ufFornecedor: m.ufFornecedor, diferimentoPta: m.diferimentoPta, mercadoriaImportada: m.mercadoriaImportada, tipoFornecedor: m.tipoFornecedor, ipiPercentual: m.ipiPercentual };
}

const CODIGO_VALIDO = /^[A-Za-z0-9._-]{1,60}$/;
/** Teto do valor unitário digitado (proteção contra digitação absurda). */
export const VALOR_NOTA_MAXIMO = 10_000_000;

export function validarCodigoComponente(valor: unknown): string {
  if (typeof valor !== 'string' || !CODIGO_VALIDO.test(valor.trim())) {
    throw new ErroValidacao('Código do componente inválido (use só letras, números, ponto, hífen ou sublinhado; até 60 caracteres).');
  }
  const codigo = valor.trim().toUpperCase();
  // "historico" é um caminho da API (`/custos-manuais/historico`), nunca um código de componente.
  if (codigo === 'HISTORICO') throw new ErroValidacao('Código do componente inválido.');
  return codigo;
}

function casasDecimais(n: number): number {
  const texto = String(n);
  if (texto.includes('e')) return 99;
  const i = texto.indexOf('.');
  return i < 0 ? 0 : texto.length - i - 1;
}

function exigirObjetoComChaves(valor: unknown, chaves: readonly string[], nome: string): Record<string, unknown> {
  if (typeof valor !== 'object' || valor === null || Array.isArray(valor)) throw new ErroValidacao(`${nome} deve ser um objeto.`);
  const o = valor as Record<string, unknown>;
  const desconhecidas = Object.keys(o).filter((k) => !chaves.includes(k));
  if (desconhecidas.length > 0) throw new ErroValidacao(`${nome}: campo(s) desconhecido(s): ${desconhecidas.join(', ')}.`);
  const faltando = chaves.filter((k) => !Object.hasOwn(o, k));
  if (faltando.length > 0) throw new ErroValidacao(`${nome}: faltam o(s) campo(s) ${faltando.join(', ')}.`);
  return o;
}

function exigirBooleano(valor: unknown, nome: string): boolean {
  if (typeof valor !== 'boolean') throw new ErroValidacao(`${nome} deve ser verdadeiro ou falso.`);
  return valor;
}

function validarValor(valor: unknown, tipo: TipoValorCusto): number {
  const nome = tipo === 'LIQUIDO' ? 'Custo líquido' : 'Valor da nota';
  if (valor === null) throw new ErroValidacao(`${nome} é obrigatório.`);
  if (typeof valor !== 'number' || !Number.isFinite(valor) || valor <= 0) {
    throw new ErroValidacao(`${nome} deve ser um número maior que zero.`);
  }
  if (valor > VALOR_NOTA_MAXIMO) throw new ErroValidacao(`${nome} acima do limite (R$ ${VALOR_NOTA_MAXIMO.toLocaleString('pt-BR')}).`);
  if (casasDecimais(valor) > 6) throw new ErroValidacao(`${nome} com mais de 6 casas decimais.`);
  return valor;
}

function validarTipoValor(valor: unknown): TipoValorCusto {
  if (typeof valor !== 'string' || !(TIPOS_VALOR_CUSTO as readonly string[]).includes(valor)) {
    throw new ErroValidacao('Tipo de valor do custo manual inválido (LIQUIDO = custo líquido, igual ao custo médio do Omie; NOTA = valor da nota, com impostos).');
  }
  return valor as TipoValorCusto;
}

function validarIpiPercentual(valor: unknown): number | null {
  if (valor === null) return null;
  if (typeof valor !== 'number' || !Number.isFinite(valor) || valor < 0 || valor >= 100) {
    throw new ErroValidacao('IPI % deve ser um número de 0 a 100 (exclusive), ou vazio.');
  }
  if (casasDecimais(valor) > 4) throw new ErroValidacao('IPI % com mais de 4 casas decimais.');
  return valor;
}

/** Valida os dados fiscais e as combinações (PTA só em MG; importada só fora de MG; Simples = IPI 0). */
export function validarDadosFiscais(o: Record<string, unknown>): DadosFiscaisCompra {
  const ufFornecedor = validarUf(o.ufFornecedor, 'UF do fornecedor');
  const diferimentoPta = exigirBooleano(o.diferimentoPta, 'Fornecedor de MG com PTA');
  const mercadoriaImportada = exigirBooleano(o.mercadoriaImportada, 'Mercadoria importada');
  if (ufFornecedor !== 'MG' && diferimentoPta) throw new ErroValidacao('"Fornecedor de MG com PTA" só se aplica a fornecedor de MG.');
  if (ufFornecedor === 'MG' && mercadoriaImportada) throw new ErroValidacao('"Mercadoria importada" só se aplica a compras de fora de MG.');
  if (typeof o.tipoFornecedor !== 'string' || !(TIPOS_FORNECEDOR_VALIDOS as readonly string[]).includes(o.tipoFornecedor)) {
    throw new ErroValidacao('Tipo de fornecedor inválido (INDUSTRIA_NORMAL, SIMPLES_NACIONAL ou COMERCIO).');
  }
  const tipoFornecedor = o.tipoFornecedor as TipoFornecedor;
  let ipiPercentual = validarIpiPercentual(o.ipiPercentual);
  if (tipoFornecedor === 'SIMPLES_NACIONAL') {
    if (ipiPercentual !== null && ipiPercentual !== 0) {
      throw new ErroValidacao('Fornecedor do Simples Nacional não dá crédito de IPI: o IPI da compra é sempre 0.');
    }
    ipiPercentual = 0;
  }
  return { ufFornecedor, diferimentoPta, mercadoriaImportada, tipoFornecedor, ipiPercentual };
}

const CHAVES_FISCAIS = ['ufFornecedor', 'diferimentoPta', 'mercadoriaImportada', 'tipoFornecedor', 'ipiPercentual'] as const;
const CHAVES_CUSTO = ['tipoValor', 'valor', ...CHAVES_FISCAIS] as const;

/** Custo manual (o código vem da URL). */
export function validarCustoManual(codigo: unknown, valor: unknown): CustoManual {
  const cod = validarCodigoComponente(codigo);
  const o = exigirObjetoComChaves(valor, CHAVES_CUSTO, 'Custo manual');
  const tipoValor = validarTipoValor(o.tipoValor);
  const v = validarValor(o.valor, tipoValor);
  if (tipoValor === 'LIQUIDO') {
    // Explícito: dado fiscal mandado com o custo líquido não entra em conta nenhuma — recusa, nunca ignora.
    const preenchidos = CHAVES_FISCAIS.filter((k) => o[k] !== null);
    if (preenchidos.length > 0) {
      throw new ErroValidacao(`Custo líquido não leva dados fiscais da compra (não há crédito a tirar): deixe vazio(s) ${preenchidos.join(', ')}.`);
    }
    return { codigo: cod, tipoValor, valor: v, ufFornecedor: null, diferimentoPta: null, mercadoriaImportada: null, tipoFornecedor: null, ipiPercentual: null };
  }
  return { codigo: cod, tipoValor, valor: v, ...validarDadosFiscais(o) };
}

function validarVersao(valor: unknown): number | null {
  if (valor === null) return null;
  if (typeof valor !== 'number' || !Number.isSafeInteger(valor) || valor < 1) {
    throw new ErroValidacao('Versão do custo manual inválida — recarregue a tela.');
  }
  return valor;
}

/** Corpo do PUT: o custo + a `versao` lida (`null` = item novo). Concorrência otimista: 409 se mudou. */
export function validarGravacaoCustoManual(codigo: unknown, valor: unknown): { versao: number | null; custo: CustoManual } {
  const o = exigirObjetoComChaves(valor, ['versao', ...CHAVES_CUSTO], 'Custo manual');
  const { versao, ...resto } = o;
  return { versao: validarVersao(versao), custo: validarCustoManual(codigo, resto) };
}

/** Corpo do DELETE: só a `versao` lida. */
export function validarRemocaoCustoManual(valor: unknown): number {
  const o = exigirObjetoComChaves(valor, ['versao'], 'Remoção do custo manual');
  const versao = validarVersao(o.versao);
  if (versao === null) throw new ErroValidacao('Versão do custo manual é obrigatória para remover.');
  return versao;
}

// ─────────────────────────────── conversão para o cálculo ───────────────────────────────

export interface CustoDoItem extends Pick<ItemCusto, 'custoBrutoUnitario' | 'custoLiquidoUnitario'> {
  /** Alíquotas usadas (fração) — `aliquotaIpi = null` = sem NCM/IPI: entra pelo bruto, sem crédito. */
  aliquotaIpi: number | null;
  aliquotaIcms: number;
  creditoIpi: number;
  creditoPisCofins: number;
}

/**
 * Custo unitário bruto e líquido do valor da nota digitado no custo manual (com impostos), pelas
 * regras de "Impostos na compra". Nunca é aplicado ao custo do Omie, que já vem líquido.
 * `ipiCadastroFracao` = alíquota de IPI do NCM no cadastro do componente no Omie (`null` = sem).
 */
export function custoDaCompraSemNota(
  valorUnitario: number,
  dados: DadosFiscaisCompra,
  ipiCadastroFracao: number | null,
  parametros: ParametrosIcmsCompra,
  pisCofins: number,
): CustoDoItem {
  const aliquotaIcms = aliquotaIcmsCompra(dados, parametros);
  const aliquotaIpi = aliquotaIpiCompraSemNota({
    tipoFornecedor: dados.tipoFornecedor,
    ipiCadastro: ipiCadastroFracao,
    ipiInformado: dados.ipiPercentual === null ? null : dados.ipiPercentual / 100,
  });
  if (aliquotaIpi === null) {
    // Indústria normal sem IPI informado e sem NCM/IPI no cadastro: pelo bruto, sem crédito nenhum.
    return { custoBrutoUnitario: valorUnitario, custoLiquidoUnitario: null, aliquotaIpi: null, aliquotaIcms, creditoIpi: 0, creditoPisCofins: 0 };
  }
  const compra = creditosDaCompra(decomporValorNota(valorUnitario, aliquotaIpi, aliquotaIcms), pisCofins);
  return {
    custoBrutoUnitario: compra.valorBruto,
    custoLiquidoUnitario: compra.custoLiquido,
    aliquotaIpi,
    aliquotaIcms,
    creditoIpi: compra.creditoIpi,
    creditoPisCofins: compra.creditoPisCofins,
  };
}

// ─────────────────────────────── prioridade Manual > Omie ───────────────────────────────

export type OrigemCusto = 'MANUAL_SIMULACAO' | 'MANUAL_SALVO' | 'OMIE' | 'SEM_CUSTO';

export interface EntradaResolucaoCusto {
  codigo: string;
  /** Custo médio do estoque no Omie (já líquido dos impostos recuperáveis). `null` ou ≤ 0 = sem custo no Omie. */
  custoOmie: number | null;
  manualSalvo: CustoManual | null;
  /** "Só nesta simulação" — não grava nada, vale só para este cálculo. */
  manualSimulacao: CustoManual | null;
  /** Escolha do operador quando o manual salvo e o Omie divergem. Sem escolha, vale o manual. */
  escolhaConflito?: 'MANUAL' | 'OMIE' | null;
  /**
   * Custo LÍQUIDO do manual salvo (sem os créditos), para comparar com o `nCMC`, que já é líquido
   * (decisão de 26/11/2026). Ausente = compara o valor digitado. Ignorado no custo LÍQUIDO (o valor já é líquido).
   */
  liquidoManualSalvo?: number | null;
}

export interface CustoResolvido {
  codigo: string;
  origem: OrigemCusto;
  /** Valor unitário que entra no cálculo (`null` = sem custo, entra como zero). */
  valorUnitario: number | null;
  /**
   * Tipo do valor do custo manual usado (`LIQUIDO` entra como está; `NOTA` tira os créditos).
   * `null` quando vale o custo do Omie (já líquido) ou não há custo.
   */
  tipoValor: TipoValorCusto | null;
  /** Dados fiscais informados pelo operador (do manual da simulação ou do salvo), se houver. `null` no custo líquido. */
  dadosFiscais: DadosFiscaisCompra | null;
  /**
   * Manual salvo e Omie com valores diferentes (comparando LÍQUIDO com líquido): a tela mostra os
   * dois para o operador escolher. `valorManual` = valor digitado (líquido ou da nota, conforme
   * `tipoValorManual`); `valorManualLiquido` = o mesmo sem os créditos; `valorOmie` = nCMC (já líquido).
   */
  conflito: { valorManual: number; valorManualLiquido: number; tipoValorManual: TipoValorCusto; valorOmie: number; escolhido: 'MANUAL' | 'OMIE' } | null;
  avisos: Aviso[];
}

const dinheiro = (v: number): string => `R$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`;

/**
 * Diferença acima disto é "valor diferente". 1e-6 = a última casa que o custo manual guarda
 * (NUMERIC(18,6), no máximo 6 casas na validação): um custo líquido digitado igual a um nCMC de 7+
 * casas nunca fica "diferente" para sempre.
 */
const TOLERANCIA_CONFLITO = 1e-6;

export function resolverCustoItem(entrada: EntradaResolucaoCusto): CustoResolvido {
  const codigo = validarCodigoComponente(entrada.codigo);
  for (const m of [entrada.manualSalvo, entrada.manualSimulacao]) {
    if (m !== null && m.codigo !== codigo) throw new ErroValidacao(`Custo manual de ${m.codigo} não pertence ao item ${codigo}.`);
  }
  if (entrada.custoOmie !== null && (typeof entrada.custoOmie !== 'number' || !Number.isFinite(entrada.custoOmie) || entrada.custoOmie < 0)) {
    throw new ErroValidacao(`Custo do Omie do item ${codigo} inválido.`);
  }
  const escolhaPedida = entrada.escolhaConflito ?? null;
  if (escolhaPedida !== null && escolhaPedida !== 'MANUAL' && escolhaPedida !== 'OMIE') throw new ErroValidacao('Escolha de custo inválida (MANUAL ou OMIE).');

  const omie = entrada.custoOmie !== null && entrada.custoOmie > 0 ? entrada.custoOmie : null;
  // Escolha "OMIE" que não se aplica mais (o item ficou sem custo no Omie, ex.: cache renovado):
  // é ignorada e vale a prioridade normal — nunca um erro que trava a tela.
  const escolha = escolhaPedida === 'OMIE' && omie === null ? null : escolhaPedida;
  const salvo = entrada.manualSalvo;
  const simulacao = entrada.manualSimulacao;
  // Dados fiscais mostrados com o item: os do manual que está valendo (simulação > salvo).
  const fiscaisDoManual = (() => {
    const m = simulacao ?? salvo;
    return m === null ? null : dadosFiscaisDoCusto(m);
  })();

  if (simulacao !== null && simulacao.valor !== null) {
    return {
      codigo,
      origem: 'MANUAL_SIMULACAO',
      valorUnitario: simulacao.valor,
      tipoValor: simulacao.tipoValor,
      dadosFiscais: dadosFiscaisDoCusto(simulacao),
      conflito: null,
      avisos: [],
    };
  }

  const manual = salvo?.valor ?? null;
  const tipoSalvo = salvo?.tipoValor ?? null;
  // Custo líquido digitado já é comparável ao nCMC; valor da nota precisa do líquido calculado (sem os créditos).
  const manualLiquido = manual === null ? null : tipoSalvo === 'LIQUIDO' ? manual : (entrada.liquidoManualSalvo ?? manual);
  if (salvo !== null && manual !== null && manualLiquido !== null && omie !== null && Math.abs(manualLiquido - omie) > TOLERANCIA_CONFLITO) {
    const escolhido = escolha ?? 'MANUAL';
    const textoManual =
      salvo.tipoValor === 'LIQUIDO'
        ? `${dinheiro(manual)} (líquido)`
        : manualLiquido === manual
          ? `${dinheiro(manual)} com impostos (sem crédito calculado)`
          : `${dinheiro(manual)} com impostos (${dinheiro(manualLiquido)} sem os créditos)`;
    return {
      codigo,
      origem: escolhido === 'OMIE' ? 'OMIE' : 'MANUAL_SALVO',
      valorUnitario: escolhido === 'OMIE' ? omie : manual,
      tipoValor: escolhido === 'OMIE' ? null : salvo.tipoValor,
      dadosFiscais: fiscaisDoManual,
      conflito: { valorManual: manual, valorManualLiquido: manualLiquido, tipoValorManual: salvo.tipoValor, valorOmie: omie, escolhido },
      avisos: [
        {
          nivel: 'AZUL',
          codigo: 'CUSTO_MANUAL_DIFERENTE_OMIE',
          item: codigo,
          mensagem: `Item ${codigo}: custo manual ${textoManual} e custo do Omie ${dinheiro(omie)} (já líquido). Está valendo o ${escolhido === 'OMIE' ? 'do Omie' : 'manual'}${escolha === null ? ' (até você escolher)' : ''}.`,
        },
      ],
    };
  }
  // Decisão de 25/11/2026: "manual" escolhido sem custo manual salvo = SEM CUSTO, com tarja amarela
  // (código do item + campo para digitar). Nunca 0 e nunca volta sozinho para o custo do Omie.
  if (escolha === 'MANUAL' && manual === null) {
    return {
      codigo,
      origem: 'SEM_CUSTO',
      valorUnitario: null,
      tipoValor: null,
      dadosFiscais: fiscaisDoManual,
      conflito: null,
      avisos: [
        {
          nivel: 'AMARELO',
          codigo: 'ITEM_SEM_CUSTO',
          item: codigo,
          mensagem: `Item ${codigo}: foi escolhido o custo manual, mas não há custo manual salvo. Digite o custo do item ${codigo}${omie === null ? '' : ` (o custo do Omie, ${dinheiro(omie)}, NÃO foi usado)`}.`,
        },
      ],
    };
  }
  if (salvo !== null && manual !== null) {
    return { codigo, origem: 'MANUAL_SALVO', valorUnitario: manual, tipoValor: salvo.tipoValor, dadosFiscais: fiscaisDoManual, conflito: null, avisos: [] };
  }
  if (omie !== null) return { codigo, origem: 'OMIE', valorUnitario: omie, tipoValor: null, dadosFiscais: fiscaisDoManual, conflito: null, avisos: [] };
  return { codigo, origem: 'SEM_CUSTO', valorUnitario: null, tipoValor: null, dadosFiscais: fiscaisDoManual, conflito: null, avisos: [] };
}
