/**
 * Leitura e gravação dos custos manuais (etapa 3), com histórico campo a campo (data, usuário,
 * valor anterior e valor novo) de toda inclusão, alteração e remoção. Só toca as tabelas
 * `precificacao_custos_manuais*` do banco do app — NUNCA grava nada no Omie.
 *
 * Concorrência otimista: toda gravação manda a `versao` lida (`null` = item novo). Se outro
 * usuário salvou ou removeu nesse meio-tempo, responde 409 em vez de desfazer a alteração dele.
 * A remoção é LÓGICA (`removido = true`) e a versão continua subindo: uma nova inclusão do mesmo
 * código nunca volta para a versão 1, então uma tela aberta antes da remoção recebe 409.
 *
 * Tipo do valor (30/11/2026): mora na tabela nova `precificacao_custos_manuais_tipo_valor`, gravada
 * na MESMA transação. Sem linha lá = `NOTA` (registro antigo). A tabela antiga exige UF e tipo de
 * fornecedor (NOT NULL, sem ALTER no banco da produção): no custo LÍQUIDO grava a UF "XX" como marca
 * de "sem dados fiscais" — e uma linha com "XX" que não esteja marcada como LÍQUIDO é recusada na
 * leitura (nunca vira uma compra de UF inventada).
 */

import type { PoolClient } from 'pg';
import { obterPool } from '../db.js';
import { ErroConflito } from '../validacao.js';
import type { TipoFornecedor, Uf } from './calculo.js';
import type { CustoManual } from './custoManual.js';
import { numeroDoBanco } from './parametrosFiscaisRepositorio.js';
import { garantirEsquemaPrecificacao, nomeTabelaCustosManuais, nomeTabelaCustosManuaisHistorico, nomeTabelaCustosManuaisTipoValor } from './schema.js';

export type CustoManualSalvo = CustoManual & {
  versao: number;
  atualizadoEm: string;
  atualizadoPor: string;
};

interface LinhaCusto {
  codigo: string;
  valor_nota: string | null;
  uf_fornecedor: string;
  diferimento_pta: boolean;
  mercadoria_importada: boolean;
  tipo_fornecedor: string;
  ipi_percentual: string | null;
  versao: number;
  removido: boolean;
  atualizado_em: Date;
  atualizado_por_nome: string;
  /** Da tabela do tipo de valor (LEFT JOIN): `null` = registro antigo = NOTA. */
  tipo_valor: string | null;
}

/** UF gravada na coluna NOT NULL da tabela antiga quando o custo é LÍQUIDO (sem dados fiscais). */
const UF_SEM_DADOS_FISCAIS = 'XX';
/** Tipo de fornecedor gravado na coluna NOT NULL (com CHECK) quando o custo é LÍQUIDO — nunca lido. */
const TIPO_FORNECEDOR_SEM_DADOS = 'COMERCIO';

function linhaParaCusto(l: LinhaCusto): CustoManualSalvo {
  const comum = {
    codigo: l.codigo,
    valor: l.valor_nota === null ? null : numeroDoBanco(l.valor_nota, 'valor_nota'),
    versao: numeroDoBanco(l.versao, 'versao'),
    atualizadoEm: l.atualizado_em.toISOString(),
    atualizadoPor: l.atualizado_por_nome,
  };
  const tipo = l.tipo_valor ?? 'NOTA';
  if (tipo === 'LIQUIDO') {
    return { ...comum, tipoValor: 'LIQUIDO', ufFornecedor: null, diferimentoPta: null, mercadoriaImportada: null, tipoFornecedor: null, ipiPercentual: null };
  }
  if (tipo !== 'NOTA') throw new Error(`Tipo de valor desconhecido no custo manual de ${l.codigo}: "${tipo}".`);
  const uf = l.uf_fornecedor.trim();
  if (uf === UF_SEM_DADOS_FISCAIS) {
    throw new Error(`Custo manual de ${l.codigo} sem dados fiscais, mas não marcado como custo líquido — registro inconsistente no banco.`);
  }
  return {
    ...comum,
    tipoValor: 'NOTA',
    ufFornecedor: uf as Uf,
    diferimentoPta: l.diferimento_pta,
    mercadoriaImportada: l.mercadoria_importada,
    tipoFornecedor: l.tipo_fornecedor as TipoFornecedor,
    ipiPercentual: l.ipi_percentual === null ? null : numeroDoBanco(l.ipi_percentual, 'ipi_percentual'),
  };
}

/** Colunas da tabela antiga, na ordem fixa do INSERT e do UPDATE. */
const COLUNAS = ['valor_nota', 'uf_fornecedor', 'diferimento_pta', 'mercadoria_importada', 'tipo_fornecedor', 'ipi_percentual'] as const;

function valoresDasColunas(c: CustoManual): Array<string | number | boolean | null> {
  if (c.tipoValor === 'LIQUIDO') return [c.valor, UF_SEM_DADOS_FISCAIS, false, false, TIPO_FORNECEDOR_SEM_DADOS, null];
  return [c.valor, c.ufFornecedor, c.diferimentoPta, c.mercadoriaImportada, c.tipoFornecedor, c.ipiPercentual];
}

/** Campos da API que entram no histórico, na ordem em que aparecem. */
const CAMPOS_HISTORICO: ReadonlyArray<Exclude<keyof CustoManual, 'codigo'>> = [
  'tipoValor',
  'valor',
  'ufFornecedor',
  'diferimentoPta',
  'mercadoriaImportada',
  'tipoFornecedor',
  'ipiPercentual',
];

export interface AlteracaoCusto {
  campo: string;
  valorAnterior: string | null;
  valorNovo: string | null;
}

/** Linha do histórico que marca a remoção (o resto das linhas da remoção traz os valores que havia). */
export const CAMPO_REGISTRO = 'registro';

const texto = (v: string | number | boolean | null): string | null => (v === null ? null : String(v));

/** Diferenças campo a campo (`atual = null`: inclusão; `novo = null`: remoção). */
export function diferencasCusto(atual: CustoManual | null, novo: CustoManual | null): AlteracaoCusto[] {
  const saida: AlteracaoCusto[] = [];
  for (const campo of CAMPOS_HISTORICO) {
    const antes = atual === null ? null : atual[campo];
    const depois = novo === null ? null : novo[campo];
    if (atual !== null && novo !== null && antes === depois) continue;
    if (atual === null && depois === null) continue;
    if (novo === null && antes === null) continue;
    saida.push({ campo, valorAnterior: texto(antes), valorNovo: texto(depois) });
  }
  return saida;
}

/** SELECT da tabela antiga com o tipo de valor ao lado (sem linha = registro antigo = NOTA). */
function selectCustos(): string {
  return `SELECT c.*, t.tipo_valor FROM ${nomeTabelaCustosManuais()} c LEFT JOIN ${nomeTabelaCustosManuaisTipoValor()} t ON t.codigo = c.codigo`;
}

/** Linha travada (FOR UPDATE), ativa ou removida — ou `null` se o código nunca foi salvo. */
async function lerComTrava(cliente: Pick<PoolClient, 'query'>, codigo: string): Promise<{ custo: CustoManualSalvo; removido: boolean } | null> {
  const { rows } = await cliente.query<LinhaCusto>(`${selectCustos()} WHERE c.codigo = $1 FOR UPDATE OF c`, [codigo]);
  const linha = rows[0];
  return linha === undefined ? null : { custo: linhaParaCusto(linha), removido: linha.removido };
}

async function registrarHistorico(cliente: Pick<PoolClient, 'query'>, codigo: string, alteracoes: AlteracaoCusto[], usuario: { id: string; nome: string }): Promise<void> {
  if (alteracoes.length === 0) return;
  await cliente.query(
    `INSERT INTO ${nomeTabelaCustosManuaisHistorico()} (usuario_id, usuario_nome, codigo, campo, valor_anterior, valor_novo)
     SELECT $1, $2, $3, * FROM UNNEST($4::text[], $5::text[], $6::text[])`,
    [usuario.id, usuario.nome, codigo, alteracoes.map((a) => a.campo), alteracoes.map((a) => a.valorAnterior), alteracoes.map((a) => a.valorNovo)],
  );
}

function quando(custo: CustoManualSalvo): string {
  return new Date(custo.atualizadoEm).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}

function conflitoAlterado(custo: CustoManualSalvo): ErroConflito {
  return new ErroConflito(`O custo manual de ${custo.codigo} foi alterado por ${custo.atualizadoPor} em ${quando(custo)} depois que você abriu a tela. Recarregue e refaça a sua alteração.`);
}

function conflitoRemovido(custo: CustoManualSalvo): ErroConflito {
  return new ErroConflito(`O custo manual de ${custo.codigo} foi removido por ${custo.atualizadoPor} em ${quando(custo)} depois que você abriu a tela. Recarregue a tela.`);
}

async function emTransacao<T>(fn: (cliente: PoolClient) => Promise<T>): Promise<T> {
  await garantirEsquemaPrecificacao();
  const cliente = await obterPool().connect();
  try {
    await cliente.query('BEGIN');
    const resultado = await fn(cliente);
    await cliente.query('COMMIT');
    return resultado;
  } catch (erro) {
    await cliente.query('ROLLBACK').catch(() => undefined);
    throw erro;
  } finally {
    cliente.release();
  }
}

export async function listarCustosManuais(): Promise<CustoManualSalvo[]> {
  await garantirEsquemaPrecificacao();
  const { rows } = await obterPool().query<LinhaCusto>(`${selectCustos()} WHERE NOT c.removido ORDER BY c.codigo`);
  return rows.map(linhaParaCusto);
}

/** Custos manuais salvos (ativos) dos códigos pedidos — códigos comparados em maiúsculas, como são gravados. */
export async function obterCustosManuais(codigos: readonly string[]): Promise<Map<string, CustoManualSalvo>> {
  await garantirEsquemaPrecificacao();
  const normalizados = [...new Set(codigos.map((c) => c.trim().toUpperCase()))];
  if (normalizados.length === 0) return new Map();
  const { rows } = await obterPool().query<LinhaCusto>(`${selectCustos()} WHERE c.codigo = ANY($1::text[]) AND NOT c.removido`, [normalizados]);
  return new Map(rows.map((l) => [l.codigo, linhaParaCusto(l)]));
}

/** Inclui ou altera. Sem alteração, não grava nada (nem histórico). */
export async function salvarCustoManual(
  custo: CustoManual,
  versaoLida: number | null,
  usuario: { id: string; nome: string },
): Promise<{ custo: CustoManualSalvo; alteracoes: number }> {
  return emTransacao(async (cliente) => {
    const linha = await lerComTrava(cliente, custo.codigo);
    const ativo = linha !== null && !linha.removido ? linha.custo : null;
    if (versaoLida === null) {
      if (ativo !== null) throw new ErroConflito(`Já existe custo manual salvo para ${custo.codigo}. Use "Alterar" na tabela (ou recarregue a tela).`);
    } else if (linha === null) {
      throw new ErroConflito(`Não há custo manual salvo para ${custo.codigo}. Recarregue a tela.`);
    } else if (linha.removido) {
      throw conflitoRemovido(linha.custo);
    } else if (linha.custo.versao !== versaoLida) {
      throw conflitoAlterado(linha.custo);
    }

    const alteracoes = diferencasCusto(ativo, custo);
    if (ativo !== null && alteracoes.length === 0) return { custo: ativo, alteracoes: 0 };
    const valores = valoresDasColunas(custo);
    const n = COLUNAS.length;
    if (linha === null) {
      const { rowCount } = await cliente.query(
        `INSERT INTO ${nomeTabelaCustosManuais()} (codigo, ${COLUNAS.join(', ')}, atualizado_por_id, atualizado_por_nome)
         VALUES ($1, ${COLUNAS.map((_, i) => `$${i + 2}`).join(', ')}, $${n + 2}, $${n + 3})
         ON CONFLICT (codigo) DO NOTHING`,
        [custo.codigo, ...valores, usuario.id, usuario.nome],
      );
      // Outro usuário incluiu o mesmo código ao mesmo tempo: nunca sobrescreve em silêncio.
      if (rowCount === 0) throw new ErroConflito(`O custo manual de ${custo.codigo} acabou de ser incluído por outro usuário. Recarregue a tela.`);
    } else {
      // Alteração, ou nova inclusão de um código removido: a versão continua subindo.
      await cliente.query(
        `UPDATE ${nomeTabelaCustosManuais()} SET ${COLUNAS.map((c, i) => `${c} = $${i + 2}`).join(', ')},
           removido = false, versao = versao + 1, atualizado_em = now(), atualizado_por_id = $${n + 2}, atualizado_por_nome = $${n + 3}
         WHERE codigo = $1`,
        [custo.codigo, ...valores, usuario.id, usuario.nome],
      );
    }
    // Tipo do valor na tabela nova, na mesma transação (sempre gravado: vale também para o NOTA).
    await cliente.query(
      `INSERT INTO ${nomeTabelaCustosManuaisTipoValor()} (codigo, tipo_valor) VALUES ($1, $2)
       ON CONFLICT (codigo) DO UPDATE SET tipo_valor = EXCLUDED.tipo_valor`,
      [custo.codigo, custo.tipoValor],
    );
    await registrarHistorico(cliente, custo.codigo, alteracoes, usuario);
    const salvo = await lerComTrava(cliente, custo.codigo);
    if (salvo === null) throw new Error(`Custo manual de ${custo.codigo} não encontrado logo após gravar.`);
    return { custo: salvo.custo, alteracoes: alteracoes.length };
  });
}

/** Remove (volta a valer o Omie), registrando no histórico o que havia. */
export async function removerCustoManual(codigo: string, versaoLida: number, usuario: { id: string; nome: string }): Promise<void> {
  await emTransacao(async (cliente) => {
    const linha = await lerComTrava(cliente, codigo);
    if (linha === null) throw new ErroConflito(`Não há custo manual salvo para ${codigo}. Recarregue a tela.`);
    if (linha.removido) throw conflitoRemovido(linha.custo);
    if (linha.custo.versao !== versaoLida) throw conflitoAlterado(linha.custo);
    await cliente.query(
      `UPDATE ${nomeTabelaCustosManuais()} SET removido = true, versao = versao + 1, atualizado_em = now(), atualizado_por_id = $2, atualizado_por_nome = $3 WHERE codigo = $1`,
      [codigo, usuario.id, usuario.nome],
    );
    await registrarHistorico(cliente, codigo, [{ campo: CAMPO_REGISTRO, valorAnterior: 'salvo', valorNovo: 'removido' }, ...diferencasCusto(linha.custo, null)], usuario);
  });
}

export interface RegistroHistoricoCusto extends AlteracaoCusto {
  alteradoEm: string;
  usuarioNome: string;
  codigo: string;
}

export async function listarHistoricoCustosManuais(codigo: string | null, limite: number): Promise<RegistroHistoricoCusto[]> {
  await garantirEsquemaPrecificacao();
  const { rows } = await obterPool().query<{ alterado_em: Date; usuario_nome: string; codigo: string; campo: string; valor_anterior: string | null; valor_novo: string | null }>(
    `SELECT alterado_em, usuario_nome, codigo, campo, valor_anterior, valor_novo FROM ${nomeTabelaCustosManuaisHistorico()}
     ${codigo === null ? '' : 'WHERE codigo = $2'} ORDER BY alterado_em DESC, id DESC LIMIT $1`,
    codigo === null ? [limite] : [limite, codigo],
  );
  return rows.map((r) => ({
    alteradoEm: r.alterado_em.toISOString(),
    usuarioNome: r.usuario_nome,
    codigo: r.codigo,
    campo: r.campo,
    valorAnterior: r.valor_anterior,
    valorNovo: r.valor_novo,
  }));
}
