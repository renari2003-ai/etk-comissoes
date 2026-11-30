# Como funciona a formação de preço

Guia para quem usa a tela "Formação de preço" do app ETK Comissão. As regras completas e as fórmulas estão em `docs/precificacao.md`.

## O que a tela faz

Você informa o produto, o cliente (ou só a UF e o tipo de cliente), as despesas, a comissão e a margem. A tela devolve dois preços:

- **Preço piso:** o menor preço que ainda entrega a margem pedida.
- **Preço cheio:** o piso mais o ICMS destacado na nota. Na venda a **contribuinte**, a ETK não recolhe esse ICMS (regime especial de MG, o PTA), então ele vira margem extra para negociar.

Na venda a **não contribuinte ou consumidor final** (inclusive contribuinte comprando para uso e consumo), o PTA não se aplica: o ICMS destacado é **recolhido** e vira custo, em MG e nas outras UFs (fora de MG, junto com o DIFAL). Nesse caso não há margem extra: o preço piso e o preço cheio são iguais.

Os dois preços aparecem sem e com IPI, por unidade e no total, com a margem antes e depois do IR/CS.

### Qual é o cenário da venda

| Venda | ICMS na nota | O ICMS é recolhido? |
| --- | --- | --- |
| **A.** Cliente de MG **com PTA (compra para industrialização)** e venda **para industrialização** | sem ICMS | — |
| **B.** Outras vendas em MG a contribuinte (sem PTA, ou com PTA mas não para industrialização) | alíquota interna de MG (18%, ou a do NCM) | não (PTA da ETK) |
| **B.** Venda em MG a não contribuinte ou para uso e consumo | alíquota interna de MG | **sim** (padrão 100%) |
| **C.** Outra UF, contribuinte | 12%, 7% ou 4% | não (PTA da ETK) |
| **D.** Outra UF, não contribuinte ou uso e consumo | 12%, 7% ou 4% + DIFAL | **sim** (padrão 100%) + DIFAL |

O cenário A precisa das **duas** coisas: o cliente ter PTA e a venda ser para industrialização. Se faltar uma, não é A.

**Onde se marca o "cliente com PTA":** o Omie não tem esse campo, então ele fica no app. No modo **💲 Precificação**, seção "Clientes com PTA (compra para industrialização)", busque o cliente no Omie pelo CNPJ/CPF ou por parte da razão social. Só o **administrador** marca ou desmarca, e toda mudança fica no histórico. Nada é gravado no Omie.

Junto do resultado podem aparecer avisos para confirmar com o fiscal:

- **"Parâmetros fiscais ainda não validados pelo fiscal":** aparece em todo cálculo enquanto a tabela fiscal estiver como **"Provisório"**. Só o administrador marca "Validado pelo fiscal".
- **"DIFAL na base simples":** aparece na venda a não contribuinte de outra UF.

Enquanto houver um desses avisos, trate o preço como provisório.

## De onde vem o custo

1. A tela busca no Omie a **estrutura do produto** (componentes, quantidades e % de perda). Os kits que têm estrutura própria são abertos até o último nível, como no relatório "Imprimir Estrutura" do Omie.
   - O custo do produto é a soma, item a item, de **quantidade × (1 + perda) × custo médio do estoque**, usando sempre o custo médio **atual**. Por isso ele pode ser diferente de um relatório antigo.
   - Um kit aberto **nunca** entra com o próprio custo junto com o dos itens de dentro dele, para não contar duas vezes. Se o kit não tem estrutura no Omie, entra com o custo médio do próprio kit.
   - Não existe GGF separado: o custo de fabricação já está dentro das **despesas fixas %** que você informa na tela.
2. Cada item recebe um custo, e a linha mostra de onde ele veio:
   - **Omie:** custo médio do estoque no Omie. **O custo do Omie já vem líquido dos impostos recuperáveis**, conforme a configuração "Custo de Estoque" do recebimento de NF-e. A ETK deve manter "ICMS é custo = SIM" (PTA) nessa configuração. Por isso o sistema não tira crédito nenhum desse custo.
   - **Manual:** custo digitado por alguém da ETK, como **custo líquido** (entra como está, igual ao custo do Omie) ou como **valor da nota, com impostos** (o sistema tira os créditos).
   - **Sem custo:** nem o Omie nem o cadastro manual têm valor. A linha aparece destacada.
3. Só no **custo manual digitado como "valor da nota, com impostos"** o sistema retira os impostos que a ETK recupera na compra: PIS/COFINS e IPI.
   - **ICMS da compra:** é sempre custo, nunca crédito. Só é 0% quando o **fornecedor é de MG e tem PTA** (diferimento). Fornecedor de MG sem PTA: o ICMS vem destacado (18%, alíquota interna) e fica no custo. Fornecedor de qualquer outra UF: 12% (4% se a mercadoria for importada).
   - **IPI da compra:** vale o IPI informado ou o tipo de fornecedor. Indústria normal (Lucro Real/Presumido) sem IPI informado usa a alíquota da **tabela NCM → IPI** para o NCM do componente (o cadastro do Omie só tem o NCM, não a alíquota). NCM vazio no Omie ou fora da tabela: o item entra sem crédito e o preço fica incompleto. Simples Nacional nunca dá crédito de IPI. Comércio/distribuidor também não, a não ser que a nota destaque IPI.

## Quando um item vem sem custo ou com custo errado

No modo **💲 Precificação**, use a seção **"Custos manuais"** (ou o botão **Custo manual** / **Digitar custo** do item na tela de formação de preço). Primeiro escolha o **tipo do valor**. Não há opção marcada: você sempre escolhe, porque um valor no tipo errado muda o preço.

**Custo líquido (igual ao custo médio do Omie).** Use quando o valor já está **sem os impostos recuperáveis**, como o custo médio do Omie ou um relatório do Omie. Preencha só o **valor unitário**. Ele entra como está, sem tirar crédito nenhum. UF, PTA, tipo de fornecedor e IPI não aparecem, porque não há crédito a tirar.

**Valor da nota, com impostos.** Use quando você tem a nota de compra. Preencha:

- **Valor da nota (obrigatório):** o valor unitário como aparece na nota de compra, **com impostos**.
- **UF do fornecedor.**
- **Fornecedor de MG com PTA?** Só aparece quando a UF é MG. "Sim" = ICMS 0% (diferimento); "Não" = ICMS destacado de 18%, que é custo.
- **Mercadoria importada?** Só aparece quando a UF não é MG. Se for importada, o ICMS da compra é 4%.
- **Tipo de fornecedor:** indústria normal, Simples Nacional ou comércio/distribuidor.
- **IPI %:**
  - Indústria normal: vazio = alíquota da tabela NCM → IPI para o NCM do componente; você pode informar outro valor.
  - Simples Nacional: fica travado em 0.
  - Comércio/distribuidor: começa em 0. Só mude se a nota destacar IPI (por exemplo, distribuidor de importado equiparado a indústria).

No valor da nota, o sistema retira os créditos sozinho. Exemplo: nota de R$ 112,00 com IPI de 12%, de fornecedor de MG com PTA. O IPI é R$ 12,00 e o PIS/COFINS é R$ 9,25, então o custo líquido fica R$ 90,75.

No valor da nota, se o componente não tem NCM no Omie (ou o NCM não está na tabela NCM → IPI), o fornecedor é indústria normal e o IPI ficou vazio, o item entra **pelo valor cheio da nota, sem descontar crédito nenhum**. O preço sai um pouco alto, nunca baixo, e fica marcado como incompleto até alguém informar o IPI. O jeito certo de resolver é corrigir o cadastro no Omie. O **relatório de conferência do cadastro** lista esses componentes.

Depois escolha:

- **Só nesta simulação:** o valor vale só para este cálculo.
- **Salvar para próximos cálculos:** o valor fica guardado e passa a valer em todos os próximos cálculos, **na frente do custo do Omie**. Toda mudança fica registrada (quem mudou, quando e qual era o valor anterior) no "Histórico dos custos manuais". Para voltar a usar o custo do Omie, clique em **Remover**.

Para alguns itens sem custo médio no Omie (MO00000037, MO00000067, MP00000045, MP00000042 e MO00000038), o formulário mostra, embaixo do valor, uma **sugestão (relatório antigo do Omie)**. É o valor por unidade que o relatório antigo usava, e ele é **líquido** (vem do custo médio do Omie, que já exclui os impostos recuperáveis). Por isso o botão **Usar sugestão** marca "Custo líquido" e copia o valor para o campo. É só sugestão: nada é gravado até você conferir e clicar em **Salvar**.

**Cuidado:** um valor líquido digitado como "valor da nota" perde os créditos duas vezes, e o preço sai **baixo demais**. Na dúvida, confira a origem do valor antes de salvar.

Se duas pessoas alterarem o mesmo item ao mesmo tempo, quem salvar por último recebe o aviso para recarregar a tela. Nada é desfeito sem aviso.

Se um item tem custo manual salvo e o Omie passar a ter custo para ele, a tela mostra **os dois valores** para você escolher qual usar. A comparação é sempre entre valores líquidos: o valor da nota é comparado já sem os créditos.

## As tarjas do resultado

Tudo o que estiver errado ou faltando aparece numa tarja no topo do resultado, dizendo o que é, em qual item e como resolver. A simulação salva e o PDF levam as mesmas tarjas.

- **Vermelha:** o preço não aparece até o problema ser resolvido. Exemplos: produto sem estrutura no Omie; UF do cliente sem alíquota na tabela fiscal ("peça ao administrador para preencher a UF X"); cadastro do cliente inconsistente; Omie fora do ar ("tente de novo em alguns minutos").
- **Amarela:** o preço aparece, mas marcado **"INCOMPLETO – não usar em cotação"**. Exemplos: item sem custo (com botão para digitar o custo), componente sem NCM ou IPI no cadastro ("corrija o cadastro do item X no Omie"), estrutura com mais de 150 componentes.
- **Azul:** informativa. Exemplos: parâmetros fiscais ainda não validados pelo fiscal (tabela fiscal "Provisório"), custo manual diferente do custo do Omie, DIFAL na base simples.

No modo reverso, um preço-alvo abaixo do piso aparece numa tarja vermelha no próprio bloco do modo reverso.

## "Preço incompleto"

Se ainda sobrar item sem custo, a tela calcula o preço assim mesmo, contando esse item como custo zero, e mostra a tarja amarela **"INCOMPLETO – não usar em cotação"** com os códigos dos itens. Item sem IPI definido não entra com zero: entra pelo valor cheio da nota, sem crédito. Esse preço está **abaixo do real**. Não use em cotação sem preencher os custos que faltam.

## Tabela fiscal (administrador)

No modo **💲 Precificação**, a "Tabela fiscal da formação de preço" mostra o **status**: **Provisório** ou **Validado pelo fiscal**. Ela começa como "Provisório". Só o administrador muda o status, e cada mudança fica no histórico (quem mudou e quando).

As alíquotas internas de cada UF (usadas no DIFAL) começam com os valores do Buscador NCM de nov/2026, sem FCP, e estão marcadas **"a confirmar pelo fiscal"**. Todas são editáveis. O percentual de recolhimento do ICMS na venda a não contribuinte / consumidor final começa em 100% e também é editável.

**IPI por NCM:** o cadastro de produto do Omie não tem alíquota de IPI, só o NCM. A tabela "IPI por NCM" diz a alíquota de cada NCM e vale para o IPI na venda do produto acabado e para o IPI da compra sem nota. Ela começa vazia (a confirmar pelo fiscal). Produto acabado com NCM fora da tabela não tem preço (tarja vermelha) até o administrador preencher o NCM.

## Salvar e exportar

Ao salvar a simulação, o sistema guarda o custo usado em cada item e de onde ele veio, para a conta poder ser refeita depois exatamente como foi feita, mesmo que o Omie ou os custos manuais mudem. A simulação também pode ser exportada em PDF para anexar ao orçamento.

## O que a tela não faz

- Não grava nada no Omie: nem preço, nem custo, nem orçamento.
- Não inclui frete nesta versão.
