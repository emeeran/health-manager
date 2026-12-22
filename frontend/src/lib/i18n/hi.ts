import type { Dictionary } from "./en";

/** Hindi dictionary — keys must mirror en.ts (type-checked). */
export const hi: Dictionary = {
  nav: {
    home: "होम",
    members: "सदस्य",
    providers: "डॉक्टर",
    medicines: "दवाइयाँ",
    dataHygiene: "डेटा स्वच्छता",
    settings: "सेटिंग्स",
  },
  header: {
    account: "खाता",
    logout: "लॉग आउट",
  },
  offline: {
    banner: "ऑफ़लाइन — सहेजा गया डेटा दिख रहा है",
  },
  update: {
    available: "अपडेट उपलब्ध है — नया संस्करण पाने के लिए पुनः लोड करें।",
    reload: "पुनः लोड",
    dismiss: "हटाएँ",
  },
  settings: {
    title: "सेटिंग्स",
    subtitle: "खाता सुरक्षा, परिवार प्रशासन और डेटा प्रबंधन।",
    tabs: {
      general: "सामान्य",
      household: "परिवार",
      data: "डेटा",
      sync: "सिंक",
      about: "परिचय",
    },
    general: {
      heading: "सामान्य",
      appearance: "रूप",
      theme: "थीम",
      themeLight: "लाइट",
      themeSepia: "सेपिया",
      themeGrey: "ग्रे",
      themeDark: "डार्क",
      language: "भाषा",
      languageHint:
        "आंशिक चिह्नित भाषाएँ केवल नेविगेशन और सेटिंग्स का अनुवाद करती हैं; बाकी ऐप अंग्रेज़ी में रहता है।",
      languagePartial: "आंशिक",
    },
    sync: {
      heading: "डिवाइसों के बीच सिंक",
      description:
        "अपने फ़ोन और कंप्यूटर को एक बार जोड़ें। उसके बाद जब भी दोनों ऐप एक ही वाई-फ़ाई पर खुले हों, वे एक-दूसरे को अपडेट रखते हैं।",
      deviceName: "इस डिवाइस का नाम",
      autoSync: "वाई-फ़ाई पर अपने-आप सिंक करें",
      autoSyncHint:
        "ऐप खुला रहने पर उसी वाई-फ़ाई पर जोड़े गए डिवाइस हर कुछ मिनट में सिंक होते हैं।",
      devices: "जोड़े गए डिवाइस",
      noDevices:
        "अभी कोई डिवाइस नहीं जोड़ा गया। शुरू करने के लिए डिवाइस जोड़ें पर टैप करें।",
      lastSync: "पिछला सिंक",
      never: "अभी सिंक नहीं हुआ",
      syncNow: "अभी सिंक करें",
      synced:
        "सिंक हुआ: {received} बदलाव और {files} फ़ाइलें मिलीं, {sent} बदलाव भेजे गए।",
      addDevice: "डिवाइस जोड़ें",
      addHelp:
        "दूसरे डिवाइस पर सेटिंग्स → सिंक खोलें और वहाँ भी डिवाइस जोड़ें पर टैप करें। दोनों एक ही वाई-फ़ाई पर हों।",
      searching: "डिवाइस खोजे जा रहे हैं…",
      thisAddress: "इस डिवाइस का पता: {address}",
      notListed: "सूची में नहीं है? दूसरे डिवाइस का पता लिखें:",
      addressPlaceholder: "जैसे 192.168.1.20",
      connect: "कनेक्ट करें",
      cancel: "रद्द करें",
      compareTitle: "जोड़ने की संख्या",
      compare:
        "जाँचें कि {name} पर यही संख्या दिख रही है, फिर दोनों डिवाइसों पर पुष्टि करें।",
      match: "संख्याएँ मेल खाती हैं",
      paired: "{name} के साथ जोड़ा गया और सिंक हुआ।",
      pairedWaiting:
        "जोड़ा गया। अब {name} पर संख्याएँ मेल खाती हैं पर टैप करें — तब पहला सिंक शुरू होगा।",
      remove: "हटाएँ",
      removeTitle: "{name} के साथ सिंक बंद करें?",
      removeMessage:
        "पहले से सिंक हुआ डेटा दोनों डिवाइसों पर रहेगा। आप कभी भी फिर से जोड़ सकते हैं।",
      offlineHeading: "एक ही वाई-फ़ाई नहीं है?",
      fileHelp:
        "दूसरे डिवाइस के लिए सिंक फ़ाइल सहेजें, उसे वहाँ ले जाएँ (USB, ईमेल, क्लाउड ड्राइव) और इम्पोर्ट करें — फिर उल्टी दिशा में भी यही करें।",
      saveFileFor: "{name} के लिए सिंक फ़ाइल सहेजें",
      importFile: "सिंक फ़ाइल इम्पोर्ट करें",
      savedTo: "सिंक फ़ाइल यहाँ सहेजी गई: {path}",
      imported: "{name} से इम्पोर्ट हुआ: {received} बदलाव और {files} फ़ाइलें।",
      codeHelp:
        "अभी जोड़ा नहीं? इस डिवाइस का जोड़ने का कोड कॉपी करें, दूसरे डिवाइस पर भेजें और वहाँ पेस्ट करें।",
      copyCode: "जोड़ने का कोड कॉपी करें",
      copied: "जोड़ने का कोड कॉपी हो गया",
      pastePlaceholder: "जोड़ने का कोड पेस्ट करें (hmsync1:…)",
      pair: "जोड़ें",
      pairedByCode:
        "{name} के साथ जोड़ा गया। दोनों को अपडेट करने के लिए सिंक फ़ाइलें बदलें।",
      failed: "सिंक विफल रहा।",
    },
    data: {
      heading: "डेटा",
      integrity: "डेटाबेस अखंडता",
      integrityOk: "डेटाबेस स्वस्थ है",
      integrityProblems: "अखंडता समस्याएँ मिलीं",
      engine: "इंजन",
      orphanCount: "अनाथ पंक्तियाँ",
      noOrphans: "कोई अनाथ संदर्भ नहीं मिले।",
      scanDuration: "स्कैन पूर्ण हुआ",
      attachmentsChecked: "अटैचमेंट जाँचे गए",
      attachmentsMissing: "गुम फ़ाइलें",
      crawlerHeading: "दवा कैटलॉग क्रॉलर",
      crawlerDescription:
        "दवा मूल्य तालिका को अद्यतन रखने के लिए सार्वजनिक फ़ार्मेसी कैटलॉग (1mg, Apollo Pharmacy) को छोटे बैचों में पीछे से क्रॉल करता है।",
      crawlerOn: "चालू",
      crawlerOff: "बंद",
      crawlerBatchHint: "प्रति बैच पेज",
      crawlerScriptMissing: "इस इंस्टॉल में क्रॉलर स्क्रिप्ट नहीं मिली",
      crawlerError: "क्रॉलर टॉगल अपडेट नहीं हो सका।",
    },
  },
};
