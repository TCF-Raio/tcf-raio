# Testes de componentes do TCF Raio para macOS

O laboratório verifica o terminal Bash, a leitura de processos, a edição de cópias XLSX e o diagnóstico local. A rotina usa dados sintéticos e não instala nem publica o aplicativo.

## Repetir o ensaio

Use um checkout limpo com Node.js 22.23.2. Na raiz, execute `npm ci --include=optional --ignore-scripts --no-audit --no-fund`. Em seguida execute `node --test` dentro de `proposta`. O esbuild deve corresponder à arquitetura da máquina. Mantenha o bit de execução de `scripts/macos/tcf-mac`.

A rotina de integração busca apenas o arquivo público `apps/agent/processo-executor.mjs` na revisão `5f50747afdde538ae1cbf8946bf995171101b684`. O teste `ci/contrato.test.mjs` aplica o ajuste do supervisor em uma pasta temporária e verifica o tratamento de falhas sem sinalizar processos. O teste nativo consulta a identidade de um processo criado pelo ensaio, utiliza o Bash do sistema e consulta o diagnóstico via JXA.

## Limites

- A ausência de uma resposta do sistema não confirma que um grupo de processos terminou. O início informado por ps tem precisão de um segundo.
- As edições XLSX gravam um novo arquivo. A cópia solicita recálculo e descarta resultados antigos de fórmulas nas abas editáveis. Recalcule no Excel antes de confiar nos valores. As abas protegidas ficam intactas.
- A acessibilidade do osascript não comprova a permissão do aplicativo. O diagnóstico não confirma login nem envia mensagens.
- Instalação completa, assinatura, permissões interativas e vínculo com uma conta real exigem validação própria.
