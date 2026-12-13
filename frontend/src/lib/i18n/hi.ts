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
        "इस डिवाइस और अपने फ़ोन या कंप्यूटर को एक जैसा रखें। दोनों तरफ़ के बदलाव मिला दिए जाते हैं; अगर एक ही चीज़ दोनों पर बदली गई हो, तो बाद वाला बदलाव रहता है।",
      deviceName: "इस डिवाइस का नाम",
      wifi: "वाई-फ़ाई पर सिंक",
      wifiHint:
        "ऐप खुला रहने पर उसी वाई-फ़ाई नेटवर्क पर जोड़े गए डिवाइस इससे सिंक कर सकते हैं।",
      reachableAt: "यहाँ उपलब्ध",
      notReachable: "दूसरे डिवाइसों से उपलब्ध नहीं",
      pairHeading: "डिवाइस जोड़ें",
      showCode: "जोड़ने का कोड दिखाएँ",
      hideCode: "हो गया",
      codeHelp:
        "दूसरे डिवाइस पर सेटिंग्स → सिंक खोलें, फिर यह कोड स्कैन करें — या इसे कॉपी करके वहाँ पेस्ट करें।",
      copy: "कोड कॉपी करें",
      copied: "कॉपी हो गया",
      scan: "कोड स्कैन करें",
      pastePlaceholder: "जोड़ने का कोड पेस्ट करें (hmsync1:…)",
      pair: "जोड़ें",
      devices: "जोड़े गए डिवाइस",
      noDevices: "अभी कोई डिवाइस नहीं जोड़ा गया।",
      waiting: "दूसरे डिवाइस की प्रतीक्षा",
      lastSync: "पिछला सिंक",
      never: "कभी सिंक नहीं हुआ",
      syncNow: "अभी सिंक करें",
      syncFile: "सिंक फ़ाइल सहेजें",
      remove: "हटाएँ",
      removeTitle: "{name} के साथ सिंक बंद करें?",
      removeMessage:
        "पहले से सिंक हुआ डेटा दोनों डिवाइसों पर रहेगा। आप कभी भी फिर से जोड़ सकते हैं।",
      fileHeading: "एक ही वाई-फ़ाई नहीं है?",
      fileHelp:
        "दूसरे डिवाइस के लिए सिंक फ़ाइल सहेजें, उसे वहाँ ले जाएँ (USB, ईमेल, क्लाउड ड्राइव) और इम्पोर्ट करें — फिर उल्टी दिशा में भी यही करें।",
      importFile: "सिंक फ़ाइल इम्पोर्ट करें",
      savedTo: "सिंक फ़ाइल यहाँ सहेजी गई: {path}",
      synced:
        "{name} के साथ सिंक हुआ: {received} बदलाव और {files} फ़ाइलें मिलीं, {sent} बदलाव भेजे गए।",
      imported: "{name} से इम्पोर्ट हुआ: {received} बदलाव और {files} फ़ाइलें।",
      paired: "{name} के साथ जोड़ा गया।",
      pairedOffline:
        "{name} के साथ जोड़ा गया, पर वाई-फ़ाई पर उस तक पहुँच नहीं हुई। दोनों डिवाइस एक ही नेटवर्क पर हों तब सिंक करें, या सिंक फ़ाइल का उपयोग करें।",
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
