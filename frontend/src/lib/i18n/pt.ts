import type { Dictionary } from "./en";

/**
 * Portuguese pilot translation. `Dictionary` (derived from en.ts) forces this
 * object to stay key-for-key identical with the English source.
 */
export const pt: Dictionary = {
  nav: {
    home: "Início",
    members: "Membros",
    providers: "Médicos",
    medicines: "Medicamentos",
    dataHygiene: "Higiene de dados",
    settings: "Configurações",
  },
  header: {
    account: "Conta",
    logout: "Terminar sessão",
  },
  offline: {
    banner: "Sem ligação — a mostrar dados em cache",
  },
  update: {
    available: "Atualização disponível — recarregue para obter a nova versão.",
    reload: "Recarregar",
    dismiss: "Dispensar",
  },
  settings: {
    title: "Configurações",
    subtitle:
      "Segurança da conta, administração do agregado e gestão de dados.",
    tabs: {
      general: "Geral",
      household: "Agregado",
      data: "Dados",
      sync: "Sincronizar",
    },
    general: {
      heading: "Geral",
      appearance: "Aparência",
      theme: "Tema",
      themeLight: "Claro",
      themeSepia: "Sépia",
      themeGrey: "Cinza",
      themeDark: "Escuro",
      language: "Idioma",
      languageHint:
        "Idiomas marcados como parciais traduzem apenas a navegação e as configurações; o restante do app continua em inglês.",
      languagePartial: "parcial",
    },
    sync: {
      heading: "Sincronizar entre dispositivos",
      description:
        "Mantenha este dispositivo e o seu telemóvel ou computador em sintonia. As alterações dos dois lados são combinadas; se o mesmo item foi editado nos dois, fica a edição mais recente.",
      deviceName: "Nome deste dispositivo",
      wifi: "Sincronizar por Wi-Fi",
      wifiHint:
        "Dispositivos emparelhados na mesma rede Wi-Fi podem sincronizar com este enquanto a aplicação estiver aberta.",
      reachableAt: "Acessível em",
      notReachable: "Não acessível a partir de outros dispositivos",
      pairHeading: "Emparelhar um dispositivo",
      showCode: "Mostrar código de emparelhamento",
      hideCode: "Concluído",
      codeHelp:
        "No outro dispositivo abra Definições → Sincronizar e leia este código — ou copie-o e cole-o lá.",
      copy: "Copiar código",
      copied: "Copiado",
      scan: "Ler código",
      pastePlaceholder: "Cole um código de emparelhamento (hmsync1:…)",
      pair: "Emparelhar",
      devices: "Dispositivos emparelhados",
      noDevices: "Ainda não há dispositivos emparelhados.",
      waiting: "À espera do outro dispositivo",
      lastSync: "Última sincronização",
      never: "Nunca sincronizado",
      syncNow: "Sincronizar agora",
      syncFile: "Guardar ficheiro de sincronização",
      remove: "Remover",
      removeTitle: "Deixar de sincronizar com {name}?",
      removeMessage:
        "Os dados já sincronizados ficam nos dois dispositivos. Pode voltar a emparelhar a qualquer momento.",
      fileHeading: "Sem Wi-Fi em comum?",
      fileHelp:
        "Guarde um ficheiro de sincronização para o outro dispositivo, leve-o até lá (USB, email, armazenamento na nuvem) e importe-o — depois faça o mesmo no sentido inverso.",
      importFile: "Importar ficheiro de sincronização",
      savedTo: "Ficheiro de sincronização guardado em {path}",
      synced:
        "Sincronizado com {name}: recebidas {received} alterações e {files} ficheiros, enviadas {sent} alterações.",
      imported:
        "Importado de {name}: {received} alterações e {files} ficheiros.",
      paired: "Emparelhado com {name}.",
      pairedOffline:
        "Emparelhado com {name}, mas não foi possível alcançá-lo por Wi-Fi. Sincronize quando os dois estiverem na mesma rede, ou use um ficheiro de sincronização.",
      failed: "A sincronização falhou.",
    },
    data: {
      heading: "Dados",
      integrity: "Integridade da base de dados",
      integrityOk: "Base de dados saudável",
      integrityProblems: "Problemas de integridade detetados",
      engine: "Motor",
      orphanCount: "Registos órfãos",
      noOrphans: "Nenhuma referência órfã encontrada.",
      scanDuration: "Verificação concluída em",
      attachmentsChecked: "anexos verificados",
      attachmentsMissing: "ficheiros em falta",
      crawlerHeading: "Rastreador de catálogos de medicamentos",
      crawlerDescription:
        "Rastreia periodicamente catálogos públicos de farmácias (1mg, Apollo Pharmacy) em pequenos lotes para manter a tabela de preços atualizada.",
      crawlerOn: "Ativado",
      crawlerOff: "Desativado",
      crawlerBatchHint: "páginas por lote",
      crawlerScriptMissing: "Script do rastreador ausente nesta instalação",
      crawlerError: "Não foi possível atualizar a opção do rastreador.",
    },
  },
};
