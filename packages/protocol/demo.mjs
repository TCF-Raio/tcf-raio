// The lab exercises one deterministic edit in an agent-created demo directory.
export const editTool = {
  name: "editar_exemplo",
  description:
    "Marca a tarefa como revisada no arquivo de demonstração do TCF.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
};
export const initialText = "Tarefa: revisar orçamento\nEstado: pendente\n";
export const editedText = "Tarefa: revisar orçamento\nEstado: revisada\n";
