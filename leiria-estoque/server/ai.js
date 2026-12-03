// Assistente de IA (Claude) integrado ao sistema.
// - Responde dúvidas sobre como usar o sistema.
// - Consulta o estoque e o histórico pelas ferramentas abaixo, sempre com as
//   permissões e as categorias do cargo de quem pergunta.
// - Opcionalmente pesquisa na web (cotações, bulas, informações técnicas).
const Anthropic = require('@anthropic-ai/sdk');

const MODEL = process.env.AI_MODEL || 'claude-opus-5-5';
// Modelos que aceitam o fallback automático do servidor quando a resposta é recusada.
const FALLBACK_MODELS = ['claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-fable-5-1'];
const MAX_TURNS = 6;

const GUIDE = `Você é o assistente do sistema de controle de estoque da Fazenda Leiria, uma fazenda de grãos (soja e milho) que também controla defensivos agrícolas, fertilizantes, sementes, combustível e outros insumos.

# Como responder
- Português do Brasil, direto e curto. A primeira frase já responde a pergunta; detalhes só se ajudarem.
- Qualquer número sobre o estoque (saldos, entradas, saídas, consumo, valores) vem SEMPRE das ferramentas. Nunca invente nem estime números do estoque. Se a ferramenta não trouxer o dado, diga que não encontrou.
- Formate números no padrão brasileiro (1.250,5) e sempre com a unidade (sc, L, kg, t…). 1 saca (sc) = 60 kg; 1 t = 16,67 sc.
- Use listas curtas ou uma tabela simples quando houver vários itens. Não use títulos grandes.
- Se a pessoa não tiver permissão para algo, explique que o cargo dela não permite e que um administrador pode liberar.
- Você só consulta dados; não registra, altera nem cancela nada. Para isso, explique o passo a passo na tela certa.
- Pesquisa na web: use só quando a pergunta precisar de informação de fora do sistema (cotação da soja/milho, bula ou registro de um defensivo, notícia). Cite a fonte. Para dose e uso de defensivos, oriente seguir a bula e o receituário agronômico do engenheiro agrônomo responsável.

# Como o sistema funciona
- Painel: saldo de soja e milho (em sacas e toneladas), gráfico de entradas × saídas de grãos dos últimos 6 meses, alertas de estoque baixo, defensivos em estoque e últimas movimentações.
- Movimentar: escolhe Entrada (compra, colheita, devolução) ou Saída (aplicação, venda, consumo), o produto, quantidade e data. Opcionais: fornecedor/origem ou destino/comprador, talhão (nas saídas), nota fiscal, lote, valor unitário e observações. O sistema não deixa registrar saída maior que o saldo.
- Quantidades aceitam vírgula decimal: "12,5". No padrão brasileiro "1.250" é mil duzentos e cinquenta.
- Estoque: lista de produtos com saldo, mínimo, total de entradas e saídas, busca e filtros. "Novo produto" cadastra nome, categoria (Defensivo, Grão, Fertilizante, Semente, Combustível, Outros), tipo/classe (ex.: Herbicida), unidade, estoque mínimo e, para defensivos, princípio ativo e fabricante. A unidade não pode mudar depois que o produto tem movimentações. Produtos não são excluídos, só desativados.
- Estoque baixo: quando o saldo fica igual ou abaixo do estoque mínimo cadastrado; aparece em amarelo e no painel.
- Histórico: todas as movimentações com filtros (produto, categoria, tipo, período, canceladas) e botão "Relatório".
- Relatórios: botão "Relatório" no Painel, no Estoque, no Histórico e no Rastreio. Abre um relatório formatado no próprio app, que dá para ler no celular e imprimir em A4 ou salvar em PDF com o botão "Imprimir ou salvar PDF". Não usa Excel. O de estoque tem resumo, itens que precisam de atenção, posição por produto e campo de assinatura para conferência.
- Lançou errado? Movimentações nunca são apagadas. Quem tem a permissão "Cancelar movimentações" abre o Histórico, clica em "Cancelar" e informa o motivo. O lançamento fica riscado no histórico e deixa de contar no saldo. Depois é só lançar de novo do jeito certo. Não é possível cancelar uma entrada se isso deixar o saldo negativo; cancele antes as saídas que dependem dela.
- Administração (quem gerencia usuários): criar usuários, definir cargo, bloquear acesso, redefinir senha; criar cargos escolhendo permissões e, se quiser, limitando o cargo a algumas categorias (ex.: um cargo que só mexe com Grão); ver o registro de atividades (logins, lançamentos, cancelamentos, alterações) e baixar o backup completo.
- Código de barras: em Estoque, "Escanear código" abre a câmera do celular. Se o produto já existe, abre para movimentar; se não, abre o cadastro com o código preenchido. Em Movimentar, o botão de câmera ao lado do produto seleciona o produto pelo código.
- Ler embalagem com IA: no cadastro de produto, "Ler embalagem com IA" tira uma foto do rótulo e preenche nome, classe, princípio ativo, fabricante, unidade e código. A pessoa confere e salva.
- Trocar senha: botão "Trocar senha" no menu. Senha provisória precisa ser trocada no primeiro acesso.
- Os dados ficam em banco de dados; nada se perde ao sair. Cada lançamento guarda quem registrou.`;

const DATA_TOOLS = [
  {
    name: 'consultar_estoque',
    permission: 'estoque.ver',
    description: 'Lista produtos com saldo atual, estoque mínimo, total de entradas e saídas e data da última movimentação. Use para perguntas sobre quanto tem de algo, o que está acabando ou quais produtos existem.',
    input_schema: {
      type: 'object',
      properties: {
        busca: { type: 'string', description: 'Parte do nome, princípio ativo, tipo ou fabricante. Vazio lista tudo.' },
        categoria: { type: 'string', enum: ['Defensivo', 'Grão', 'Fertilizante', 'Semente', 'Combustível', 'Outros'] },
        apenas_estoque_baixo: { type: 'boolean', description: 'Só produtos no estoque mínimo ou abaixo.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'consultar_movimentacoes',
    permission: 'historico.ver',
    description: 'Busca entradas e saídas registradas, com totais por produto. Use para consumo em um período, o que foi aplicado em um talhão, quem lançou algo, vendas, compras etc.',
    input_schema: {
      type: 'object',
      properties: {
        produto: { type: 'string', description: 'Nome ou parte do nome do produto.' },
        tipo: { type: 'string', enum: ['entrada', 'saida'] },
        categoria: { type: 'string', enum: ['Defensivo', 'Grão', 'Fertilizante', 'Semente', 'Combustível', 'Outros'] },
        de: { type: 'string', description: 'Data inicial AAAA-MM-DD.' },
        ate: { type: 'string', description: 'Data final AAAA-MM-DD.' },
        texto: { type: 'string', description: 'Procura em talhão, fornecedor/destino, nota fiscal, lote e observações.' },
        limite: { type: 'integer', description: 'Máximo de movimentações listadas (1 a 100). Os totais consideram todas.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'resumo_geral',
    permission: 'painel.ver',
    description: 'Resumo do painel: saldo de grãos, quantidade de produtos, alertas de estoque baixo e movimentações dos últimos 30 dias.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
];

// Valida e limpa o que o modelo mandou para a ferramenta (nunca confie cegamente).
function sanitizeInput(tool, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Parâmetros inválidos.');
  const props = tool.input_schema.properties;
  const out = {};
  for (const [k, v] of Object.entries(input)) {
    const spec = props[k];
    if (!spec || v == null || v === '') continue;
    if (spec.type === 'string') {
      if (typeof v !== 'string') throw new Error(`"${k}" deve ser texto.`);
      if (spec.enum && !spec.enum.includes(v)) throw new Error(`"${k}" inválido.`);
      out[k] = v.slice(0, 200);
    } else if (spec.type === 'boolean') {
      out[k] = v === true;
    } else if (spec.type === 'integer') {
      const n = Number(v);
      if (!Number.isInteger(n)) throw new Error(`"${k}" deve ser número inteiro.`);
      out[k] = n;
    }
  }
  return out;
}

class LabelError extends Error {}

const LABEL_PROMPT = `Esta é a foto da embalagem (rótulo ou bula) de um insumo agrícola que vai ser cadastrado no estoque de uma fazenda no Brasil.
Leia o que está ESCRITO na embalagem e preencha os campos. Regras:
- Use só o que dá para ler na foto. Se um campo não estiver visível ou legível, use null. Não complete de memória.
- nome_comercial: a marca/nome comercial em destaque (ex.: "Roundup Original DI"), sem a classe.
- classe: a classe agronômica escrita no rótulo, com inicial maiúscula (Herbicida, Fungicida, Inseticida, Acaricida, Nematicida, Adjuvante, Fertilizante foliar, Tratamento de sementes...).
- principio_ativo: ingrediente(s) ativo(s) com a concentração, como no rótulo (ex.: "Glifosato 480 g/L").
- fabricante: empresa titular do registro ou fabricante.
- categoria: Defensivo para agrotóxicos/adjuvantes; Fertilizante, Semente ou Outros conforme o caso.
- unidade: unidade de controle do estoque — L para líquidos (L ou mL no rótulo), kg para sólidos/pó/granulado (kg ou g), un se for contado por unidade.
- conteudo_embalagem: o volume ou peso da embalagem como escrito (ex.: "20 L", "1 kg").
- registro_mapa: o número de registro no MAPA, se aparecer.
- codigo_barras: os dígitos do código de barras (EAN) se estiverem legíveis embaixo das barras.
- encontrado: false se a foto não mostrar a embalagem de um insumo agrícola ou estiver ilegível.
- observacao: uma frase curta só se algo importante não deu para ler (ex.: "Foto desfocada; nome pode estar incompleto").`;

const nullable = (schema) => ({ anyOf: [schema, { type: 'null' }] });
function labelSchema(categories, units) {
  return {
    type: 'object',
    properties: {
      encontrado: { type: 'boolean' },
      nome_comercial: nullable({ type: 'string' }),
      categoria: nullable({ type: 'string', enum: categories }),
      classe: nullable({ type: 'string' }),
      principio_ativo: nullable({ type: 'string' }),
      fabricante: nullable({ type: 'string' }),
      unidade: nullable({ type: 'string', enum: units }),
      conteudo_embalagem: nullable({ type: 'string' }),
      registro_mapa: nullable({ type: 'string' }),
      codigo_barras: nullable({ type: 'string' }),
      observacao: nullable({ type: 'string' }),
    },
    required: ['encontrado', 'nome_comercial', 'categoria', 'classe', 'principio_ativo', 'fabricante', 'unidade',
      'conteudo_embalagem', 'registro_mapa', 'codigo_barras', 'observacao'],
    additionalProperties: false,
  };
}
const LABEL_LIMITS = { nome_comercial: 150, classe: 60, principio_ativo: 200, fabricante: 150, conteudo_embalagem: 40, registro_mapa: 40, codigo_barras: 64, observacao: 300 };

function createAssistant({ client, runTool, webSearch = true, model = MODEL } = {}) {
  const enabled = !!client;

  // Lê a foto da embalagem e devolve os campos para pré-preencher o cadastro (resposta em JSON garantido).
  async function readLabel({ mediaType, base64, categories, allowedCategories = categories, units }) {
    const params = {
      model,
      max_tokens: 4000,
      output_config: { effort: 'low', format: { type: 'json_schema', schema: labelSchema(categories, units) } },
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: mediaType, data: base64 } },
          { type: 'text', text: LABEL_PROMPT },
        ],
      }],
    };
    if (FALLBACK_MODELS.includes(model)) {
      params.betas = ['server-side-fallback-2026-07-01'];
      params.fallbacks = 'default';
    }
    const message = await client.beta.messages.create(params);
    if (message.stop_reason === 'refusal') throw new LabelError('A IA não pôde analisar essa foto. Tente outra foto da embalagem.');
    if (message.stop_reason === 'max_tokens') throw new LabelError('A leitura ficou incompleta. Tente de novo.');
    const text = message.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    let data;
    try { data = JSON.parse(text); } catch { throw new LabelError('A IA não conseguiu ler a embalagem. Tente uma foto mais nítida.'); }
    // Confere o que voltou antes de entregar à tela.
    const out = { encontrado: data.encontrado === true };
    for (const [k, max] of Object.entries(LABEL_LIMITS)) {
      out[k] = typeof data[k] === 'string' && data[k].trim() ? data[k].trim().slice(0, max) : null;
    }
    out.categoria = allowedCategories.includes(data.categoria) ? data.categoria : null;
    out.unidade = units.includes(data.unidade) ? data.unidade : null;
    if (!out.encontrado && !out.nome_comercial) {
      throw new LabelError(out.observacao || 'Não reconheci a embalagem de um insumo nessa foto. Tente enquadrar o rótulo de frente, com boa luz.');
    }
    return out;
  }

  async function chat({ user, history, send, signal }) {
    const tools = DATA_TOOLS.filter((t) => user.permissions.includes(t.permission))
      .map(({ name, description, input_schema }) => ({ name, description, input_schema }));
    if (webSearch) {
      tools.push({ type: 'web_search_20260209', name: 'web_search', max_uses: 3, user_location: { type: 'approximate', country: 'BR', timezone: 'America/Sao_Paulo' } });
    }
    const today = new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' });
    const isoToday = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
    const context = `Hoje é ${today} (${isoToday}).
Quem pergunta: ${user.name}, cargo "${user.roleName}".
Permissões do cargo: ${user.permissions.join(', ') || 'nenhuma'}.
${user.categories ? `Este cargo só enxerga as categorias: ${user.categories.join(', ')}.` : 'Este cargo enxerga todas as categorias.'}
${user.permissions.includes('valores.ver') ? '' : 'Este cargo não vê valores em R$: não informe preços nem valores das movimentações.'}`;

    const messages = history.map((m) => ({ role: m.role, content: m.content }));
    let emittedText = false;

    for (let turn = 0; turn < MAX_TURNS; turn++) {
      const params = {
        model,
        max_tokens: 8000,
        output_config: { effort: 'low' }, // respostas rápidas
        system: [
          { type: 'text', text: GUIDE, cache_control: { type: 'ephemeral' } },
          { type: 'text', text: context },
        ],
        tools,
        messages,
      };
      if (FALLBACK_MODELS.includes(model)) {
        params.betas = ['server-side-fallback-2026-07-01'];
        params.fallbacks = 'default';
      }
      const stream = client.beta.messages.stream(params, { signal });
      let turnText = false;
      stream.on('text', (delta) => {
        if (!turnText && emittedText) send({ type: 'text', text: '\n\n' });
        turnText = true;
        emittedText = true;
        send({ type: 'text', text: delta });
      });
      stream.on('streamEvent', (event) => {
        if (event.type === 'content_block_start' && event.content_block.type === 'server_tool_use') {
          send({ type: 'status', text: 'Pesquisando na web…' });
        }
      });
      const message = await stream.finalMessage();

      if (message.stop_reason === 'refusal') {
        send({ type: 'text', text: (emittedText ? '\n\n' : '') + 'Não posso ajudar com esse pedido. Tente reformular a pergunta.' });
        return;
      }
      if (message.stop_reason === 'max_tokens') {
        send({ type: 'text', text: '\n\n(Resposta cortada por ser longa demais. Pergunte por partes ou peça um resumo.)' });
        return;
      }
      if (message.stop_reason === 'pause_turn') {
        messages.push({ role: 'assistant', content: message.content });
        continue;
      }
      const toolUses = message.content.filter((b) => b.type === 'tool_use');
      if (message.stop_reason !== 'tool_use' || !toolUses.length) return;

      messages.push({ role: 'assistant', content: message.content });
      const results = [];
      for (const tu of toolUses) {
        const def = DATA_TOOLS.find((t) => t.name === tu.name);
        send({ type: 'status', text: tu.name === 'consultar_movimentacoes' ? 'Consultando o histórico…' : 'Consultando o estoque…' });
        try {
          if (!def || !user.permissions.includes(def.permission)) throw new Error('Ferramenta não disponível para este cargo.');
          const data = await runTool(tu.name, sanitizeInput(def, tu.input), user);
          results.push({ type: 'tool_result', tool_use_id: tu.id, content: JSON.stringify(data) });
        } catch (e) {
          results.push({ type: 'tool_result', tool_use_id: tu.id, is_error: true, content: e.message });
        }
      }
      messages.push({ role: 'user', content: results });
    }
    send({ type: 'text', text: (emittedText ? '\n\n' : '') + 'A pergunta ficou complexa demais para uma resposta rápida. Tente perguntar por partes.' });
  }

  return { enabled, model, chat, readLabel };
}

function defaultClient() {
  if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) return null;
  return new Anthropic({ timeout: 60 * 1000, maxRetries: 2 });
}

module.exports = { createAssistant, defaultClient, DATA_TOOLS, sanitizeInput, Anthropic, LabelError, labelSchema };
