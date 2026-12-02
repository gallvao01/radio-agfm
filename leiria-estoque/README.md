# Fazenda Leiria — Controle de Estoque

App web para controlar o estoque da Fazenda Leiria: **defensivos** (que você mesmo cadastra), **soja**, **milho**, fertilizantes, sementes e outros insumos. Funciona no computador e no celular.

## O que tem

- **Login** com usuário e senha. No primeiro acesso, cada pessoa é obrigada a trocar a senha provisória.
- **Painel**: soja e milho em estoque (sacas e toneladas), gráfico de entradas × saídas de grãos nos últimos 6 meses, alertas de estoque baixo, defensivos em estoque e últimas movimentações.
- **Movimentar**: registra entradas (compra, colheita) e saídas (aplicação, venda). Campos: quantidade, data, fornecedor/destino, talhão, nota fiscal, lote, valor unitário e observações. O app **não deixa registrar saída maior que o estoque**.
- **Estoque**: cadastro de produtos (nome, categoria, tipo/classe, unidade, princípio ativo, fabricante, estoque mínimo), com busca e filtros.
- **Histórico**: todas as movimentações com filtros por produto, categoria, tipo e período, e **exportação para planilha (CSV, abre no Excel)**.
- **Usuários** (só para administradores): criar pessoas com perfil *Operador* ou *Administrador*, bloquear acesso e redefinir senha.

## Para não perder nada

- Os dados ficam em um **banco de dados** (MySQL em produção), fora do código. Reimplantar o app não apaga nada.
- **Movimentações nunca são apagadas.** Se algo foi lançado errado, um administrador *cancela* informando o motivo. O registro continua no histórico (riscado, com quem cancelou e por quê) e deixa de contar no estoque.
- Produtos não são excluídos, apenas desativados, para manter o histórico.
- Cada movimentação guarda quem a registrou.
- Botão **Backup completo** (administrador): baixa um arquivo JSON com todos os produtos, movimentações e usuários.

## Como rodar no computador (teste)

Requer Node.js 22.13 ou mais novo.

```
cd leiria-estoque
npm install
npm start
```

Abra `http://localhost:5180`. Sem configuração de MySQL, o app usa um banco SQLite local em `data/leiria.db` (bom para testar, **não use em produção na Hostinger**: esse arquivo é apagado a cada reimplantação).

**Primeiro acesso:** usuário `admin`, senha `Leiria@2026` (ou o valor da variável `ADMIN_PASSWORD` no primeiro start). O app pede para trocar a senha logo em seguida.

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
| `ADMIN_PASSWORD` | senha inicial do admin (opcional) |
| `PORT` | definida pela hospedagem |

As tabelas são criadas automaticamente na primeira execução, já com **Soja** e **Milho** cadastrados (em sacas de 60 kg).
Use **HTTPS** (domínio com certificado): o cookie de login é marcado como seguro automaticamente.

## Testes

```
npm test
```

## Estrutura

- `server/index.js`: API (login, produtos, movimentações, painel, usuários, backup)
- `server/db.js`: banco de dados (MySQL ou SQLite) e criação das tabelas
- `public/`: interface (`index.html`, `app.js`, `style.css`)
- `test/api.test.js`: teste do fluxo completo
