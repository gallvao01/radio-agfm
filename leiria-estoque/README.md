# Fazenda Leiria — Controle de Estoque

App web para controlar o estoque da Fazenda Leiria: **defensivos** (que você mesmo cadastra), **soja**, **milho**, fertilizantes, sementes e outros insumos. Funciona no computador e no celular.

## O que tem

- **Login** com usuário e senha. No primeiro acesso, cada pessoa é obrigada a trocar a senha provisória.
- **Assistente de IA** (botão "Assistente" no canto da tela): responde na hora, em português, perguntas como "quanto tenho de soja?", "quanto glifosato saiu este mês?", "o que foi aplicado no talhão 3?" ou "como cancelo um lançamento?". Consulta o estoque e o histórico de verdade (nunca inventa números), respeita o cargo de quem pergunta e pode pesquisar na web (cotações, bulas).
- **Painel**: soja e milho em estoque (sacas e toneladas), gráfico de entradas × saídas de grãos nos últimos 6 meses, alertas de estoque baixo, defensivos em estoque e últimas movimentações.
- **Movimentar**: registra entradas (compra, colheita) e saídas (aplicação, venda). Campos: quantidade, data, fornecedor/destino, talhão, nota fiscal, lote, valor unitário e observações. O app **não deixa registrar saída maior que o estoque**.
- **Estoque**: cadastro de produtos (nome, categoria, tipo/classe, unidade, princípio ativo, fabricante, estoque mínimo), com busca e filtros.
- **Histórico**: todas as movimentações com filtros por produto, categoria, tipo e período, e **relatório para imprimir ou salvar em PDF** com os filtros aplicados.
- **Administração**:
  - **Usuários**: criar, escolher o cargo, bloquear acesso, redefinir senha e ver o último acesso.
  - **Cargos**: cada cargo tem uma lista de permissões (ver painel, registrar entradas, registrar saídas, cadastrar produtos, ver valores em R$, emitir relatório de movimentações, cancelar, usar a IA, gerenciar usuários, ver atividades, baixar backup) e pode ser **limitado a algumas categorias**, por exemplo um cargo "Armazém" que só vê e movimenta Grão. Vêm prontos: Administrador (fixo, acesso total), Gerente, Operador e Consulta, e você pode criar outros.
  - **Atividades**: registro de tudo o que foi feito (logins, tentativas de login erradas, lançamentos, cancelamentos, produtos, usuários, cargos, exportações e perguntas à IA), com filtros.

## Para não perder nada

- Os dados ficam em um **banco de dados** (MySQL em produção), fora do código. Reimplantar o app não apaga nada.
- **Movimentações nunca são apagadas.** Se algo foi lançado errado, um administrador *cancela* informando o motivo. O registro continua no histórico (riscado, com quem cancelou e por quê) e deixa de contar no estoque.
- Produtos não são excluídos, apenas desativados, para manter o histórico.
- Cada movimentação guarda quem a registrou.
- Botão **Backup completo** (em Administração): baixa um arquivo JSON com produtos, movimentações, cargos, usuários e atividades.
- Lançamentos feitos ao mesmo tempo por várias pessoas são tratados com segurança: o saldo nunca fica negativo e um lançamento não é cancelado duas vezes.

## Como rodar no computador (teste)

Requer Node.js 22.13 ou mais novo.

```
cd leiria-estoque
npm install
npm start
```

Abra `http://localhost:5180`. Sem configuração de MySQL, o app usa um banco SQLite local em `data/leiria.db` (bom para testar, **não use em produção na Hostinger**: esse arquivo é apagado a cada reimplantação).

**Primeiro acesso:** entre com o **Admin master**, usuário `Leiria` (a senha inicial foi combinada com o dono; pode ser trocada por `MASTER_PASSWORD` antes do primeiro start). O Admin master tem acesso total, não pode ser bloqueado nem rebaixado, e só ele mesmo altera a própria conta. Em *Trocar senha* ele define uma senha nova a qualquer momento. Os demais usuários (por exemplo, o Nicolas) são criados em **Admin → Usuários** e trocam a senha provisória no primeiro acesso.

## Publicar (Hostinger ou similar)

1. Crie um banco MySQL no painel da hospedagem.
2. Crie o app Node.js apontando para a pasta `leiria-estoque`, com comando de início `npm start`.
3. Configure as variáveis de ambiente:

| Variável | Exemplo |
|---|---|
| `DB_HOST` | `localhost` |
| `DB_PORT` | `3306` |
| `DB_USER` | usuário do MySQL |
| `DB_PASSWORD` | senha do MySQL |
| `DB_NAME` | nome do banco |
| `MASTER_PASSWORD` | opcional; senha inicial do Admin master (`Leiria`), usada só quando a conta é criada |
| `ADMIN_PASSWORD` | opcional; cria também um usuário `admin` provisório com essa senha |
| `ANTHROPIC_API_KEY` | chave da API da Anthropic, para ligar o assistente de IA |
| `AI_MODEL` | opcional; padrão `claude-opus-5-5` |
| `AI_WEB_SEARCH` | opcional; `0` desliga a pesquisa na web do assistente |
| `API_RATE_LIMIT` | opcional; requisições por minuto por endereço (padrão 1200) |
| `PORT` | definida pela hospedagem |

As tabelas são criadas automaticamente na primeira execução, já com **Soja** e **Milho** cadastrados (em sacas de 60 kg) e os cargos padrão. Quem já usava a versão anterior é atualizado sozinho: o antigo "admin" vira Administrador e os demais viram Operador.

### Assistente de IA

Crie uma chave em [platform.claude.com](https://platform.claude.com) e coloque em `ANTHROPIC_API_KEY`. Sem a chave, o app funciona normalmente e o botão do assistente não aparece.

- Usa o Claude Opus 5.5 com esforço baixo e resposta em tempo real (as palavras aparecem conforme são geradas), para responder rápido.
- Só consulta dados: não registra nem altera nada. Ele enxerga apenas o que o cargo de quem pergunta pode ver (categorias, histórico, valores em R$).
- Cada pessoa pode fazer até 15 perguntas por minuto. Cada pergunta é cobrada pela Anthropic por uso; uma pergunta típica custa poucos centavos de dólar.
- Se a resposta for recusada por segurança, o servidor tenta automaticamente outro modelo (*fallback*).

### Proteção contra erros de lançamento

- Antes de gravar, o app mostra um **resumo para confirmar** (quantidade em destaque, produto, data, estoque antes e depois). "Corrigir" volta ao formulário sem gravar nada.
- Enquanto se digita, a quantidade aparece interpretada (ex.: `1.250` = mil duzentos e cinquenta; `12,5` = doze e meio) com o estoque que vai ficar.
- Saída maior que o estoque é recusada (no celular e de novo no servidor, com trava no banco para dois lançamentos ao mesmo tempo).
- **Sem lançamento em dobro**: se a internet cair e a pessoa tocar de novo em registrar, o servidor reconhece o reenvio e não grava duas vezes.
- Data no futuro é recusada; "hoje" é sempre o dia no horário de Brasília, no celular e no servidor.
- Nada é apagado: lançamentos errados são cancelados com motivo e ficam no histórico e no registro de atividades.

### Relatórios (sem Excel)

O botão **Relatório** (Painel, Estoque, Histórico e Rastreio) abre um relatório formatado dentro do próprio app, sem precisar de Excel ou outro programa:

- **Estoque**: resumo (soja, milho, abaixo do mínimo, zerados), lista do que precisa de atenção e posição de cada produto por categoria, com linha de assinatura para conferência.
- **Movimentações**: com os filtros escolhidos no Histórico; totais por produto e todos os lançamentos (cancelados riscados, com motivo).
- **Rastreio**: quem fez o quê, quando e de qual aparelho, com os filtros escolhidos.
- **No celular**: lê na própria tela, com as tabelas em cartões.
- **Imprimir ou salvar PDF**: um toque abre a impressão do aparelho. Sai em **A4** (estoque em pé; movimentações e rastreio deitados), com cabeçalho da fazenda, cabeçalho da tabela repetido em cada página e "Página X de Y". No celular, a mesma tela permite *Salvar como PDF* para mandar por WhatsApp ou e-mail.

### Rastreio de atividades (Admin)

Em **Admin → Rastreio de atividades** fica o registro de quem fez cada alteração: entradas, saídas, cancelamentos (com motivo), cadastro e edição de produtos (cada campo com o valor antigo → novo), usuários, cargos e acessos. Mostra quando, quem, o produto e o aparelho (computador, Android ou iPhone).

- Filtros por tipo de ação, produto, pessoa, período e busca livre (NF, lote, talhão…); botão **Relatório** para imprimir ou salvar em PDF.
- No Estoque, o botão **Rastrear** de cada produto abre o histórico completo dele.
- Os registros não podem ser apagados nem editados pelo app. Só vê quem tem a permissão "Ver registro de atividades".

### Código de barras e leitura da embalagem

- **Escanear código de barras**: botão 📷 em *Estoque* (produto já cadastrado → abre a movimentação; código novo → abre o cadastro com o código preenchido), em *Movimentar* (seleciona o produto) e no campo "Código de barras" do cadastro. Usa a câmera traseira do celular. No Android/Chrome usa o leitor nativo; no iPhone e outros navegadores usa um leitor embutido (ZXing). Se a câmera não abrir, dá para digitar o código.
  - **Sem leitura errada**: o código só é aceito quando sai igual em duas leituras seguidas e, nos códigos de embalagem (EAN/UPC), com o dígito verificador correto. Código digitado com o último dígito errado pede confirmação.
  - Lê o código **deitado ou em pé** (frascos e galões), com bipe e vibração ao ler. Botão **Lanterna** quando o celular permite (Android), para galpão escuro. Se a pessoa sair do app, a câmera desliga e volta sozinha.
  - Produto importado (UPC, 12 dígitos) é reconhecido igual, venha a leitura com 12 ou 13 dígitos.
- **Leitor USB no computador**: um leitor de código de barras USB ou Bluetooth (desses de caixa de loja) funciona sem configurar nada. Em *Estoque* ou *Movimentar*, é só bipar a embalagem: produto cadastrado abre a movimentação; código novo abre o cadastro. No campo "Código de barras" do cadastro, o Enter do leitor não salva o formulário antes da hora.
- **Ler embalagem com IA** (no cadastro de produto, para quem pode gerenciar produtos): tire uma foto do rótulo e a IA preenche nome comercial, tipo/classe, princípio ativo, fabricante, unidade e código. Os campos preenchidos ficam destacados: **confira antes de salvar**, nada é gravado sozinho. Avisa se o produto já existe. Limite de 10 fotos por minuto por pessoa; exige `ANTHROPIC_API_KEY`.
- A câmera do navegador **só funciona em HTTPS** (ou `localhost`).

### No celular

O app foi feito para usar no telefone: menu embaixo, tabelas viram cartões, filtros recolhíveis e campos que não dão zoom no iPhone. Dá para instalar como aplicativo na tela inicial (precisa de HTTPS):

- **Android (Chrome)**: menu ⋮ → *Instalar app* (ou *Adicionar à tela inicial*).
- **iPhone (Safari)**: botão Compartilhar → *Adicionar à Tela de Início*.

Instalado, abre em tela cheia com o ícone da fazenda. Os dados continuam no servidor; sem internet o app abre mas avisa que precisa de conexão para consultar ou registrar.

Use **HTTPS** (domínio com certificado): o cookie de login é marcado como seguro automaticamente.

## Testes

```
npm test
```

Para rodar os mesmos testes contra um MySQL vazio: `TEST_MYSQL=1 DB_HOST=... DB_USER=... DB_PASSWORD=... DB_NAME=... npm test`.

## Estrutura

- `server/index.js`: API (login, produtos, movimentações, painel, administração, IA, backup)
- `server/ai.js`: assistente de IA (instruções, ferramentas de consulta, streaming)
- `server/permissions.js`: lista de permissões e cargos padrão
- `server/db.js`: banco de dados (MySQL ou SQLite), criação das tabelas e migração
- `public/`: interface (`index.html`, `app.js`, `style.css`)
- `test/api.test.js`: testes do fluxo completo, das permissões e da IA (com cliente simulado)
