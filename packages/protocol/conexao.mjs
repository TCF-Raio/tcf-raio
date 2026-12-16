// Endereços públicos do TCF Raio que aparecem para o usuário: no site (apps/web/public/conectar.js)
// e na janela de configurações do computador (apps/agent/permissoes-ui.mjs). Ficam num lugar só;
// tests/conexao.test.mjs confere que o site usa os mesmos.
// Domínio próprio desde 24/11/2026: site, login, painel, OAuth e programa instalado usam todos
// tcfraio.com.br (SITE, gravada no programa e em TCF_AUTH_ORIGIN). O endereço antigo
// da Vercel só redireciona para cá; o projeto tcf-cloud-web nunca pode ser apagado (ninguém pode
// ficar com o nome).
export const SITE = "https://tcfraio.com.br";
// Mesmo serviço (mesmo banco e mesmas chaves) sob endereço novo: um vínculo feito no endereço antigo
// é reaproveitado pelo programa novo, sem vincular de novo. Só vale do antigo para o do pacote.
export const ORIGENS_RENOMEADAS = Object.freeze({ "https://tcf-cloud-web.vercel.app": SITE });
// O endereço que o usuário cola no ChatGPT (o /mcp do relay).
export const MCP_URL = "https://relay.tcfraio.com.br/mcp";
// Página da extensão na Chrome Web Store (publicada em 04/12/2026). Em português, para os botões
// baterem com as fotos do passo a passo («Usar no Chrome», «Adicionar extensão»).
export const EXTENSION_STORE_URL = "https://chromewebstore.google.com/detail/tcf-raio-navegador/iioleahgjhiimbndaibfojkkbddpdloi?hl=pt-BR";
// Página de Plugins do ChatGPT (onde se adiciona o servidor MCP personalizado; o «Modo desenvolvedor» saiu).
export const CHATGPT_CONNECTORS_URL = "https://chatgpt.com/plugins";
export const OPENAI_GUIDE_URL = "https://developers.openai.com/plugins/deploy/connect-chatgpt";
export const extensionUrl = () => EXTENSION_STORE_URL ?? SITE + "/navegador.html#instalar";
