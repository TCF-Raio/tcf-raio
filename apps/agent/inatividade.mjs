// Estados de compatibilidade só adiam o fechamento. Não iniciam nem retomam ações.
export const OPERACAO_EM_CURSO = new Set(["em_andamento", "em_andamento_etapa", "aguardando_avanco", "aguardando_permitir", "entrar_no_chatgpt"]);
export const ESPERA_CLIENTE = new Set(["pendente", "falhou", "parado", "aguardando_autorizar", "aguardando_aceite", "aguardando_teste", "escolher_conexao", "sem_navegador"]);
