// O que cada sistema precisa fornecer ao agente. Uma peça faltando é erro na partida
// (o agente não inicia), nunca «permitido».
export const FUNCOES = Object.freeze([
  // pastas
  "descricao",
  "pastaPessoal",
  "pastaEstado",
  "pastaCapturas",
  "pastasDoPrograma",
  "arquivosDeOrigem",
  "expandirTil",
  // caminhos
  "dentroDe",
  "mesmoCaminho",
  "identidade",
  "identidades",
  "canonico",
  // identidade lida pelo próprio sistema (no Windows com bigint): string, null (não existe)
  // ou SEM_IDENTIDADE (existe, mas sem identidade confiável: quem chama recusa)
  "identidadeDoCaminho",
  // forma absoluta conferida de um caminho gravado (lança se não for válido neste sistema)
  "caminhoAbsoluto",
  // «dentro de» para LIBERAR (pastas do titular): grafia exata do caminho real; a recusa
  // usa dentroDe, que no Windows ignora maiúsculas (mais largo = mais seguro para recusar)
  "dentroDeLiberado",
  // proteções
  "ehPrograma",
  "rodaSozinho",
  "montagemDaSessao",
  "montagensRemotas",
  "lerTabelaMontagens",
  // arquivo
  "sincronizarPasta",
  "abrirSemSeguirLink",
  // Pode devolver Promise<boolean>. Os chamadores aguardam (stat, caminho): Linux
  // confere uid do stat; Windows confere o caminho pela ACL/SID.
  "ehDoUsuario",
  "nomeDaCopia",
  // permissões
  "padraoPermissoes",
  // terminal
  "shell",
  "checkCommand",
  "encerrarArvore",
  "mesmoUsuarioDaConexao",
  // processo
  "abrirEndereco",
  "sessaoLogin",
  "marcaMaquina",
  "linhaDeComandoDoPid",
  "donoDoProcesso",
  // caminho absoluto de um git instalado pelo sistema (nunca da pasta do projeto ou do usuário), ou null
  "localizarGit",
]);

export const VALORES = Object.freeze({
  nome: "string",
  separador: "string",
  suportado: "boolean",
  ferramentasLiberadas: "boolean",
  terminalDisponivel: "boolean",
  CICLO: "string",
  PROC_LINK: "string",
  RECUSA_LINK_INTERNO: "string",
  pastasQueBuscaPula: "object",
  // Bandeiras de open(): no Linux, O_NOFOLLOW e O_NONBLOCK; no Windows, 0 declarado (lá não
  // existem, e a proteção equivalente é feita de outro jeito ou ainda não se aplica).
  O_NAO_SEGUIR: "number",
  O_NAO_BLOQUEAR: "number",
  // Nome do executável do git no PATH (no Windows, git.exe).
  programaGit: "string",
  // Quais das bandeiras acima este sistema exige diferentes de zero: sem elas, não inicia.
  BANDEIRAS_EXIGIDAS: "object",
});

/** Identidade de um arquivo que existe mas não tem identidade confiável (FAT, número grande demais). */
export const SEM_IDENTIDADE = "\0sem-identidade";

export class SistemaNaoSuportado extends Error {}

/** Confere a camada de um sistema; devolve-a congelada ou lança dizendo o que falta. */
export function conferirContrato(camada) {
  const faltando = [
    ...FUNCOES.filter((nome) => typeof camada?.[nome] !== "function"),
    ...Object.entries(VALORES)
      .filter(([nome, tipo]) => typeof camada?.[nome] !== tipo)
      .map(([nome]) => nome),
  ];
  if (camada?.nome === "windows")
    for (const nome of ["exigirTokenComum", "protegerEstado", "copiarDacl"])
      if (typeof camada[nome] !== "function") faltando.push(nome);
  for (const nome of Array.isArray(camada?.BANDEIRAS_EXIGIDAS) ? camada.BANDEIRAS_EXIGIDAS : [])
    if (!Number.isSafeInteger(camada[nome]) || camada[nome] <= 0) faltando.push(nome);
  if (faltando.length)
    throw new SistemaNaoSuportado("A camada do sistema " + (camada?.nome ?? "?") + " está incompleta: falta " + faltando.join(", ") + ".");
  if (camada.suportado !== true) throw new SistemaNaoSuportado("Sistema não suportado: " + camada.nome + ".");
  return Object.freeze({ ...camada });
}
