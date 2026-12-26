// Apenas classifica a prova. Nunca reescreve o padrão da ferramenta.
// A busca é por fragmento e ignora caixa. Um glob só é equivalente com
// asterisco dos dois lados. Espaços, extensões, aspas e listas mudam a busca.
const marcador = /tcf-oficial-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}/gi;
export function desafios(padrao) {
  return typeof padrao === "string" ? (padrao.match(marcador) ?? []).map(s => s.toLowerCase()) : [];
}
export function desafioUnico(padrao) {
  const encontrados = desafios(padrao);
  if (encontrados.length !== 1) return null;
  const [alvo] = encontrados, texto = padrao.toLowerCase();
  return texto === alvo || texto === "*" + alvo + "*" ? alvo : null;
}
