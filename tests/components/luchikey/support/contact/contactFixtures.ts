import type { ContactChannel } from "@/lib/api/relayUsage";
import type { GatewaySettings } from "@/lib/api/relayUsage";

/** 测试用的联系渠道（号码、链接都是编的） */
export function channel(
  overrides: Partial<ContactChannel> = {},
): ContactChannel {
  return {
    id: "",
    type: "wechat",
    label: "",
    value: "",
    url: "",
    qrUrl: "",
    description: "",
    primary: false,
    enabled: true,
    sortOrder: 0,
    ...overrides,
  };
}

/** 联系客服用得上的公开设置（别的开关都当没开） */
export function contactSettings(
  overrides: Partial<GatewaySettings> = {},
): GatewaySettings {
  return {
    contactInfo: "",
    contactChannels: [],
    contactServiceHours: "",
    docUrl: "",
    supportTicketsEnabled: false,
    ...overrides,
  } as GatewaySettings;
}
