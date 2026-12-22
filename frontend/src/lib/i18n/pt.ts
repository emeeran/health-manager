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
      about: "Sobre",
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
        "Emparelhe o telemóvel e o computador uma vez. Depois disso mantêm-se atualizados sempre que as duas aplicações estiverem abertas na mesma rede Wi-Fi.",
      deviceName: "Nome deste dispositivo",
      autoSync: "Sincronizar automaticamente por Wi-Fi",
      autoSyncHint:
        "Dispositivos emparelhados na mesma rede Wi-Fi sincronizam a cada poucos minutos enquanto a aplicação está aberta.",
      devices: "Dispositivos emparelhados",
      noDevices:
        "Ainda não há dispositivos emparelhados. Toque em Adicionar dispositivo para começar.",
      lastSync: "Última sincronização",
      never: "Ainda não sincronizado",
      syncNow: "Sincronizar agora",
      synced:
        "Sincronizado: recebidas {received} alterações e {files} ficheiros, enviadas {sent} alterações.",
      addDevice: "Adicionar dispositivo",
      addHelp:
        "No outro dispositivo abra Definições → Sincronizar e toque também em Adicionar dispositivo. Os dois têm de estar na mesma rede Wi-Fi.",
      searching: "A procurar dispositivos…",
      thisAddress: "Endereço deste dispositivo: {address}",
      notListed: "Não aparece? Introduza o endereço do outro dispositivo:",
      addressPlaceholder: "p. ex. 192.168.1.20",
      connect: "Ligar",
      cancel: "Cancelar",
      compareTitle: "Número de emparelhamento",
      compare:
        "Confirme que {name} mostra o mesmo número e depois confirme nos dois dispositivos.",
      match: "Os números coincidem",
      paired: "Emparelhado com {name} e sincronizado.",
      pairedWaiting:
        "Emparelhado. Agora toque em Os números coincidem em {name} — a primeira sincronização começa nessa altura.",
      remove: "Remover",
      removeTitle: "Deixar de sincronizar com {name}?",
      removeMessage:
        "Os dados já sincronizados ficam nos dois dispositivos. Pode voltar a emparelhar a qualquer momento.",
      offlineHeading: "Sem Wi-Fi em comum?",
      fileHelp:
        "Guarde um ficheiro de sincronização para o outro dispositivo, leve-o até lá (USB, email, armazenamento na nuvem) e importe-o — depois faça o mesmo no sentido inverso.",
      saveFileFor: "Guardar ficheiro de sincronização para {name}",
      importFile: "Importar ficheiro de sincronização",
      savedTo: "Ficheiro de sincronização guardado em {path}",
      imported:
        "Importado de {name}: {received} alterações e {files} ficheiros.",
      codeHelp:
        "Ainda não emparelhou? Copie o código de emparelhamento deste dispositivo, envie-o para o outro e cole-o lá.",
      copyCode: "Copiar código de emparelhamento",
      copied: "Código de emparelhamento copiado",
      pastePlaceholder: "Cole um código de emparelhamento (hmsync1:…)",
      pair: "Emparelhar",
      pairedByCode:
        "Emparelhado com {name}. Troque ficheiros de sincronização para atualizar os dois.",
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
