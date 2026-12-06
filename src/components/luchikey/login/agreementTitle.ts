import type { RelayAgreementDocument } from "@/lib/api/relayAccount";

const TITLE_EN_MAP: Record<string, string> = {
  服务条款: "Terms of Service",
  服務條款: "Terms of Service",
  用户协议: "Terms of Service",
  用戶協議: "Terms of Service",
  隐私政策: "Privacy Policy",
  隱私政策: "Privacy Policy",
  使用政策: "Usage Policy",
  支持的国家或地区: "Supported Countries and Regions",
  支持的國家或地區: "Supported Countries and Regions",
  特定服务条款: "Service-Specific Terms",
  特定服務條款: "Service-Specific Terms",
  免责声明: "Disclaimer",
  免責聲明: "Disclaimer",
};

const ID_EN_MAP: Record<string, string> = {
  terms: "Terms of Service",
  tos: "Terms of Service",
  user_agreement: "Terms of Service",
  privacy: "Privacy Policy",
  privacy_policy: "Privacy Policy",
  usage: "Usage Policy",
  usage_policy: "Usage Policy",
  countries: "Supported Countries and Regions",
  supported_countries: "Supported Countries and Regions",
  service_terms: "Service-Specific Terms",
  disclaimer: "Disclaimer",
};

/** 仅在英文界面把默认中文法律文档标题（或默认 id）本地化为英文 */
export function localizeAgreementTitle(
  doc: Pick<RelayAgreementDocument, "id" | "title">,
  language: string,
): string {
  if (!language.toLowerCase().startsWith("en")) {
    return doc.title;
  }
  const trimmed = doc.title.trim();
  if (TITLE_EN_MAP[trimmed]) {
    return TITLE_EN_MAP[trimmed];
  }
  const hasCjk = /[\u4e00-\u9fff]/.test(trimmed);
  if (hasCjk || !trimmed) {
    const idKey = doc.id.trim().toLowerCase();
    if (ID_EN_MAP[idKey]) return ID_EN_MAP[idKey];
  }
  return doc.title;
}
