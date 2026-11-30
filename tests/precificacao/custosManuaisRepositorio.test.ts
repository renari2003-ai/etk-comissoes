import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CustoManual } from '../../src/precificacao/custoManual.js';

// Banco de verdade, mas SÓ o isolado (PGlite da suíte `npx vitest run -c vitest.isolado.config.ts`):
// fora dela este arquivo é pulado — nunca cria, escreve ou dropa tabela no banco compartilhado
// (que é o da produção). Tabelas descartáveis por teste, também com prefixo "precificacao_".
vi.setConfig({ testTimeout: 30000 });
const NO_BANCO_ISOLADO = process.env.BANCO_ISOLADO_PGLITE === '1';

const VARIAVEIS = [
  'PRECIFICACAO_PARAMETROS_TABELA',
  'PRECIFICACAO_ICMS_UF_TABELA',
  'PRECIFICACAO_ICMS_MG_NCM_TABELA',
  'PRECIFICACAO_HISTORICO_TABELA',
  'PRECIFICACAO_CUSTOS_MANUAIS_TABELA',
  'PRECIFICACAO_CUSTOS_MANUAIS_HISTORICO_TABELA',
  'PRECIFICACAO_CUSTOS_MANUAIS_TIPO_VALOR_TABELA',
] as const;
let tabelas: string[] = [];

async function importarRepositorio(): Promise<typeof import('../../src/precificacao/custosManuaisRepositorio.js')> {
  vi.resetModules();
  return import('../../src/precificacao/custosManuaisRepositorio.js');
}

const OPERADOR = { id: 'u-1', nome: 'Operador Teste' };
const OUTRO = { id: 'u-2', nome: 'Outro Operador' };

const custo = (sobrescrever: Partial<CustoManual> = {}): CustoManual => ({
  codigo: 'MP00000045',
  tipoValor: 'NOTA',
  valor: 3.5,
  ufFornecedor: 'MG',
  diferimentoPta: true,
  mercadoriaImportada: false,
  tipoFornecedor: 'INDUSTRIA_NORMAL',
  ipiPercentual: 12,
  ...sobrescrever,
});

beforeEach(() => {
  if (!NO_BANCO_ISOLADO) return;
  const sufixo = `${Date.now()}_${Math.random().toString(36).slice(2)}`;
  tabelas = VARIAVEIS.map((variavel, i) => {
    const nome = `precificacao_teste_cm${i}_${sufixo}`;
    process.env[variavel] = nome;
    return nome;
  });
});

afterEach(async () => {
  if (!NO_BANCO_ISOLADO) return;
  const { obterPool } = await import('../../src/db.js');
  for (const tabela of tabelas) await obterPool().query(`DROP TABLE IF EXISTS ${tabela}`);
  for (const variavel of VARIAVEIS) delete process.env[variavel];
});

describe.skipIf(!NO_BANCO_ISOLADO)('repositório de custos manuais (PGlite isolado)', () => {
  it('inclui, lista e registra a inclusão no histórico (campo a campo, com o usuário)', async () => {
    const { salvarCustoManual, listarCustosManuais, listarHistoricoCustosManuais } = await importarRepositorio();
    const { custo: salvo, alteracoes } = await salvarCustoManual(custo(), null, OPERADOR);
    expect(salvo).toMatchObject({ ...custo(), versao: 1, atualizadoPor: 'Operador Teste' });
    expect(alteracoes).toBe(7);
    expect(await listarCustosManuais()).toEqual([salvo]);
    const historico = await listarHistoricoCustosManuais('MP00000045', 50);
    expect(historico.map((h) => [h.campo, h.valorAnterior, h.valorNovo]).sort()).toEqual([
      ['diferimentoPta', null, 'true'],
      ['ipiPercentual', null, '12'],
      ['mercadoriaImportada', null, 'false'],
      ['tipoFornecedor', null, 'INDUSTRIA_NORMAL'],
      ['tipoValor', null, 'NOTA'],
      ['ufFornecedor', null, 'MG'],
      ['valor', null, '3.5'],
    ]);
    expect(historico.every((h) => h.usuarioNome === 'Operador Teste')).toBe(true);
  });

  it('altera só o que mudou (histórico com valor anterior) e sobe a versão; sem mudança, não grava nada', async () => {
    const { salvarCustoManual, listarHistoricoCustosManuais } = await importarRepositorio();
    const primeiro = await salvarCustoManual(custo(), null, OPERADOR);
    const segundo = await salvarCustoManual(custo({ valor: 4.25 }), primeiro.custo.versao, OUTRO);
    expect(segundo.custo).toMatchObject({ valor: 4.25, versao: 2, atualizadoPor: 'Outro Operador' });
    expect((await listarHistoricoCustosManuais(null, 1))[0]).toMatchObject({ campo: 'valor', valorAnterior: '3.5', valorNovo: '4.25', usuarioNome: 'Outro Operador' });
    const igual = await salvarCustoManual(custo({ valor: 4.25 }), 2, OPERADOR);
    expect(igual.alteracoes).toBe(0);
    expect(igual.custo.versao).toBe(2);
    expect(await listarHistoricoCustosManuais('MP00000045', 50)).toHaveLength(8);
  });

  it('registro antigo sem valor da nota (null) continua sendo lido (vale como "sem custo manual")', async () => {
    const { salvarCustoManual, obterCustosManuais } = await importarRepositorio();
    await salvarCustoManual(custo({ codigo: 'MP1', valor: null, ufFornecedor: 'SP', diferimentoPta: false, ipiPercentual: null }), null, OPERADOR);
    const mapa = await obterCustosManuais(['MP1', 'NAO_EXISTE']);
    expect([...mapa.keys()]).toEqual(['MP1']);
    expect(mapa.get('MP1')).toMatchObject({ valor: null, ufFornecedor: 'SP', ipiPercentual: null });
  });

  it('concorrência: gravar em cima de leitura antiga (ou incluir de novo um item que já existe) dá 409', async () => {
    const { salvarCustoManual, listarCustosManuais } = await importarRepositorio();
    await salvarCustoManual(custo(), null, OPERADOR);
    await salvarCustoManual(custo({ valor: 5 }), 1, OUTRO);
    await expect(salvarCustoManual(custo({ valor: 6 }), 1, OPERADOR)).rejects.toThrow(/alterado por Outro Operador.*Recarregue/);
    await expect(salvarCustoManual(custo({ valor: 7 }), null, OPERADOR)).rejects.toThrow(/Já existe custo manual salvo para MP00000045/);
    expect((await listarCustosManuais())[0]!.valor).toBe(5);
  });

  it('remove (volta a valer o Omie) com histórico; versão errada dá 409; remover de novo dá 409', async () => {
    const { salvarCustoManual, removerCustoManual, listarCustosManuais, listarHistoricoCustosManuais, obterCustosManuais } = await importarRepositorio();
    await salvarCustoManual(custo(), null, OPERADOR);
    await expect(removerCustoManual('MP00000045', 9, OPERADOR)).rejects.toThrow(/Recarregue/);
    await removerCustoManual('MP00000045', 1, OUTRO);
    expect(await listarCustosManuais()).toEqual([]);
    expect((await obterCustosManuais(['mp00000045'])).size).toBe(0);
    const removidos = (await listarHistoricoCustosManuais('MP00000045', 50)).filter((h) => h.usuarioNome === 'Outro Operador');
    expect(removidos.map((h) => [h.campo, h.valorAnterior, h.valorNovo])).toContainEqual(['registro', 'salvo', 'removido']);
    expect(removidos.map((h) => [h.campo, h.valorAnterior, h.valorNovo])).toContainEqual(['valor', '3.5', null]);
    // Dois operadores removendo ao mesmo tempo: o segundo recebe 409 (não 400).
    await expect(removerCustoManual('MP00000045', 1, OPERADOR)).rejects.toThrow(/removido por Outro Operador.*Recarregue/);
    await expect(removerCustoManual('NUNCA_SALVO', 1, OPERADOR)).rejects.toThrow(/Não há custo manual salvo para NUNCA_SALVO/);
    // Gravar com a versão antiga depois da remoção: 409.
    await expect(salvarCustoManual(custo(), 1, OPERADOR)).rejects.toThrow(/removido por Outro Operador/);
  });

  it('remover e incluir de novo NÃO volta a versão para 1: uma tela aberta antes da remoção recebe 409 (sem sobrescrever)', async () => {
    const { salvarCustoManual, removerCustoManual, listarCustosManuais } = await importarRepositorio();
    const lidoPorA = (await salvarCustoManual(custo(), null, OPERADOR)).custo; // A tem a versão 1 na tela
    await removerCustoManual('MP00000045', 1, OUTRO); // B remove (versão 2)
    const incluidoPorC = (await salvarCustoManual(custo({ valor: 9, ufFornecedor: 'SP', diferimentoPta: false }), null, OUTRO)).custo; // C inclui de novo
    expect(incluidoPorC.versao).toBe(3);
    await expect(salvarCustoManual(custo({ valor: 4 }), lidoPorA.versao, OPERADOR)).rejects.toThrow(/alterado por Outro Operador/);
    expect((await listarCustosManuais())[0]).toMatchObject({ valor: 9, ufFornecedor: 'SP' });
  });

  it('nome de tabela fora do prefixo precificacao_ é recusado antes de qualquer SQL', async () => {
    process.env.PRECIFICACAO_CUSTOS_MANUAIS_TABELA = 'usuarios';
    const { listarCustosManuais } = await importarRepositorio();
    await expect(listarCustosManuais()).rejects.toThrow(/precisa começar com "precificacao_"/);
  });
});

describe.skipIf(!NO_BANCO_ISOLADO)('custo manual LÍQUIDO no banco (tabela nova do tipo do valor, PGlite isolado)', () => {
  const liquido = (valor: number): CustoManual => ({
    codigo: 'MP00000045',
    tipoValor: 'LIQUIDO',
    valor,
    ufFornecedor: null,
    diferimentoPta: null,
    mercadoriaImportada: null,
    tipoFornecedor: null,
    ipiPercentual: null,
  });

  it('grava e lê de volta SEM dados fiscais; histórico só com tipo e valor', async () => {
    const { salvarCustoManual, listarCustosManuais, obterCustosManuais, listarHistoricoCustosManuais } = await importarRepositorio();
    const { custo: salvo, alteracoes } = await salvarCustoManual(liquido(15.7), null, OPERADOR);
    expect(salvo).toMatchObject({ ...liquido(15.7), versao: 1 });
    expect(alteracoes).toBe(2);
    expect(await listarCustosManuais()).toEqual([salvo]);
    expect((await obterCustosManuais(['MP00000045'])).get('MP00000045')).toEqual(salvo);
    const historico = await listarHistoricoCustosManuais('MP00000045', 50);
    expect(historico.map((h) => [h.campo, h.valorAnterior, h.valorNovo]).sort()).toEqual([
      ['tipoValor', null, 'LIQUIDO'],
      ['valor', null, '15.7'],
    ]);
  });

  it('trocar de LÍQUIDO para NOTA (e de volta): o tipo e os dados fiscais entram no histórico', async () => {
    const { salvarCustoManual, listarHistoricoCustosManuais } = await importarRepositorio();
    await salvarCustoManual(liquido(15.7), null, OPERADOR);
    const nota = await salvarCustoManual(custo({ valor: 15.7 }), 1, OUTRO);
    expect(nota.custo).toMatchObject({ tipoValor: 'NOTA', valor: 15.7, ufFornecedor: 'MG', diferimentoPta: true, tipoFornecedor: 'INDUSTRIA_NORMAL', ipiPercentual: 12, versao: 2 });
    const doOutro = (await listarHistoricoCustosManuais('MP00000045', 50)).filter((h) => h.usuarioNome === 'Outro Operador');
    expect(doOutro.map((h) => [h.campo, h.valorAnterior, h.valorNovo]).sort()).toEqual([
      ['diferimentoPta', null, 'true'],
      ['ipiPercentual', null, '12'],
      ['mercadoriaImportada', null, 'false'],
      ['tipoFornecedor', null, 'INDUSTRIA_NORMAL'],
      ['tipoValor', 'LIQUIDO', 'NOTA'],
      ['ufFornecedor', null, 'MG'],
    ]);
    const deVolta = await salvarCustoManual(liquido(15.7), 2, OPERADOR);
    expect(deVolta.custo).toMatchObject({ ...liquido(15.7), versao: 3 });
  });

  /** Cria a tabela de custos manuais como ela estava ANTES da coluna (e a tabela separada do commit 0083a5b). */
  async function criarTabelasAntigas(): Promise<{ custos: string; separada: string }> {
    const { obterPool } = await import('../../src/db.js');
    const custos = process.env.PRECIFICACAO_CUSTOS_MANUAIS_TABELA!;
    const separada = process.env.PRECIFICACAO_CUSTOS_MANUAIS_TIPO_VALOR_TABELA!;
    await obterPool().query(`
      CREATE TABLE ${custos} (
        codigo TEXT PRIMARY KEY,
        valor_nota NUMERIC(18,6) NULL CHECK (valor_nota IS NULL OR valor_nota > 0),
        uf_fornecedor CHAR(2) NOT NULL,
        diferimento_pta BOOLEAN NOT NULL,
        mercadoria_importada BOOLEAN NOT NULL,
        tipo_fornecedor TEXT NOT NULL CHECK (tipo_fornecedor IN ('INDUSTRIA_NORMAL', 'SIMPLES_NACIONAL', 'COMERCIO')),
        ipi_percentual NUMERIC(7,4) NULL CHECK (ipi_percentual IS NULL OR (ipi_percentual >= 0 AND ipi_percentual < 100)),
        versao INTEGER NOT NULL DEFAULT 1,
        removido BOOLEAN NOT NULL DEFAULT false,
        atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
        atualizado_por_id TEXT NOT NULL,
        atualizado_por_nome TEXT NOT NULL
      )`);
    await obterPool().query(`CREATE TABLE ${separada} (codigo TEXT PRIMARY KEY, tipo_valor TEXT NOT NULL CHECK (tipo_valor IN ('LIQUIDO', 'NOTA')))`);
    await obterPool().query(
      `INSERT INTO ${custos} (codigo, valor_nota, uf_fornecedor, diferimento_pta, mercadoria_importada, tipo_fornecedor, ipi_percentual, atualizado_por_id, atualizado_por_nome)
       VALUES ('MP00000001', 3.5, 'MG', true, false, 'INDUSTRIA_NORMAL', 12, 'u-1', 'Operador Teste'),
              ('MP00000002', 15.7, 'XX', false, false, 'COMERCIO', NULL, 'u-1', 'Operador Teste'),
              ('MP00000003', 8, 'SP', false, false, 'SIMPLES_NACIONAL', NULL, 'u-1', 'Operador Teste')`,
    );
    await obterPool().query(`INSERT INTO ${separada} VALUES ('MP00000002', 'LIQUIDO'), ('MP00000003', 'NOTA')`);
    return { custos, separada };
  }

  it('migração: registro antigo vira NOTA; o LÍQUIDO da tabela separada (UF "XX") vira a coluna, com os dados fiscais nulos', async () => {
    await criarTabelasAntigas();
    const { obterCustosManuais, salvarCustoManual } = await importarRepositorio();
    const lidos = await obterCustosManuais(['MP00000001', 'MP00000002', 'MP00000003']);
    expect(lidos.get('MP00000001')).toMatchObject({ tipoValor: 'NOTA', valor: 3.5, ufFornecedor: 'MG', diferimentoPta: true, tipoFornecedor: 'INDUSTRIA_NORMAL', ipiPercentual: 12, versao: 1 });
    expect(lidos.get('MP00000002')).toMatchObject({ ...liquido(15.7), codigo: 'MP00000002', versao: 1 });
    expect(lidos.get('MP00000003')).toMatchObject({ tipoValor: 'NOTA', ufFornecedor: 'SP', tipoFornecedor: 'SIMPLES_NACIONAL' });
    // Depois da migração, a tabela antiga aceita gravar um LÍQUIDO novo (UF etc. nulos).
    const novo = await salvarCustoManual({ ...liquido(9), codigo: 'MP00000004' }, null, OPERADOR);
    expect(novo.custo).toMatchObject({ tipoValor: 'LIQUIDO', valor: 9, ufFornecedor: null });
  });

  it('migração é idempotente: rodar de novo não muda nada (nem desfaz uma troca posterior para NOTA)', async () => {
    await criarTabelasAntigas();
    const primeira = await importarRepositorio();
    await primeira.salvarCustoManual({ ...custo({ codigo: 'MP00000002', valor: 15.7 }) }, 1, OPERADOR);
    // Nova instância (cold start): o esquema roda de novo; a tabela separada ainda diz LÍQUIDO.
    const segunda = await importarRepositorio();
    expect((await segunda.obterCustosManuais(['MP00000002'])).get('MP00000002')).toMatchObject({ tipoValor: 'NOTA', ufFornecedor: 'MG', versao: 2 });
  });

  it('o CHECK do banco recusa linha inconsistente (NOTA sem UF ou com a marca XX, LÍQUIDO com dado fiscal)', async () => {
    const { salvarCustoManual } = await importarRepositorio();
    const { obterPool } = await import('../../src/db.js');
    const tabela = process.env.PRECIFICACAO_CUSTOS_MANUAIS_TABELA!;
    await salvarCustoManual(custo(), null, OPERADOR);
    await expect(obterPool().query(`UPDATE ${tabela} SET uf_fornecedor = NULL`)).rejects.toThrow();
    // A marca "XX" de uma versão antiga nunca fica como NOTA (Preview antigo gravando por cima falha).
    await expect(obterPool().query(`UPDATE ${tabela} SET uf_fornecedor = 'XX'`)).rejects.toThrow();
    await expect(obterPool().query(`UPDATE ${tabela} SET tipo_valor = 'LIQUIDO'`)).rejects.toThrow();
    await salvarCustoManual({ ...liquido(15.7), codigo: 'MP00000046' }, null, OPERADOR);
    await expect(obterPool().query(`UPDATE ${tabela} SET ipi_percentual = 5 WHERE codigo = 'MP00000046'`)).rejects.toThrow();
  });
});

