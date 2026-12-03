// Permissões que um cargo pode ter. A chave é gravada no banco; o rótulo aparece no painel.
const PERMISSIONS = [
  { key: 'painel.ver', label: 'Ver painel', group: 'Consulta' },
  { key: 'estoque.ver', label: 'Ver estoque e produtos', group: 'Consulta' },
  { key: 'historico.ver', label: 'Ver histórico de movimentações', group: 'Consulta' },
  { key: 'valores.ver', label: 'Ver valores em R$', group: 'Consulta' },
  { key: 'ia.usar', label: 'Usar o assistente de IA', group: 'Consulta' },
  { key: 'mov.entrada', label: 'Registrar entradas', group: 'Operação' },
  { key: 'mov.saida', label: 'Registrar saídas', group: 'Operação' },
  { key: 'produtos.gerenciar', label: 'Cadastrar e editar produtos', group: 'Operação' },
  { key: 'historico.exportar', label: 'Emitir relatório de movimentações (imprimir / PDF)', group: 'Operação' },
  { key: 'mov.cancelar', label: 'Cancelar movimentações', group: 'Gestão' },
  { key: 'usuarios.gerenciar', label: 'Gerenciar usuários e cargos', group: 'Gestão' },
  { key: 'auditoria.ver', label: 'Ver registro de atividades', group: 'Gestão' },
  { key: 'backup.baixar', label: 'Baixar backup completo', group: 'Gestão' },
];
const PERMISSION_KEYS = PERMISSIONS.map((p) => p.key);

const ALL = PERMISSION_KEYS;
const DEFAULT_ROLES = [
  {
    name: 'Administrador',
    description: 'Acesso total, incluindo usuários, cargos, cancelamentos e backup.',
    permissions: ALL,
    system: 1,
  },
  {
    name: 'Gerente',
    description: 'Opera e acompanha tudo, cancela lançamentos e vê atividades. Não gerencia usuários.',
    permissions: ALL.filter((k) => !['usuarios.gerenciar', 'backup.baixar'].includes(k)),
    system: 0,
  },
  {
    name: 'Operador',
    description: 'Registra entradas e saídas e cadastra produtos.',
    permissions: ['painel.ver', 'estoque.ver', 'historico.ver', 'ia.usar', 'mov.entrada', 'mov.saida', 'produtos.gerenciar'],
    system: 0,
  },
  {
    name: 'Consulta',
    description: 'Apenas visualiza o estoque e o histórico.',
    permissions: ['painel.ver', 'estoque.ver', 'historico.ver', 'ia.usar'],
    system: 0,
  },
];

function cleanPermissions(list) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter((k) => PERMISSION_KEYS.includes(k)))];
}

module.exports = { PERMISSIONS, PERMISSION_KEYS, DEFAULT_ROLES, cleanPermissions };
