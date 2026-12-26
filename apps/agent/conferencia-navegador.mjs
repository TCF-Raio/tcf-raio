export function conferenciaNavegador({ aviso, avisoCodigo, frente, aberto, estado }) {
  let codigoNaFrente;
  return async (r, pendente) => {
    const codigo =
      !r.ok && /Click Allow|Permitir|Allow\b/i.test(r.saida)
        ? r.saida.match(/\b(\d{3} \d{3})\b/)?.[1]
        : undefined;
    if (codigo && codigo !== codigoNaFrente) {
      codigoNaFrente = codigo;
      try {
        if (Number.isSafeInteger(aberto?.pid)) frente?.(aberto.pid);
      } catch {}
    }
    if (codigo || pendente)
      await aviso?.({
        estado,
        motivo: "pareamento",
        mensagem: avisoCodigo(codigo),
        ...(codigo ? { codigo } : {}),
      });
  };
}

export async function conferirPrimeiroVinculo({
  prova,
  publicKey,
  abertura,
  agora,
  anteriores,
  olhar,
  consultar,
  seguir,
  emPausa,
  mostrarConferencia,
}) {
  // O primeiro vínculo no Windows precisa do clique também no navegador próprio.
  // Mostre o código sem esperar o prazo automático e sem aceitar uma sessão manual.
  if (
    prova?.conexoes === 1 &&
    prova.publicKey === publicKey &&
    prova.aguardandoPermitir === true &&
    prova.conexoesAtuais?.length === 1
  ) {
    const nova = prova.conexoesAtuais[0];
    if (
      nova?.inicio > abertura &&
      nova.inicio <= agora() &&
      typeof nova.id === "string" &&
      !anteriores.has(nova.id)
    ) {
      const leitura = await olhar();
      const atual = await consultar();
      if (!(await seguir())) return false;
      if (
        atual?.conexoes === 1 &&
        atual.publicKey === publicKey &&
        atual.aguardandoPermitir === true &&
        atual.conexoesAtuais?.[0]?.id === nova.id &&
        !emPausa(atual)
      )
        await mostrarConferencia(leitura, true);
    }
  }
  return true;
}
