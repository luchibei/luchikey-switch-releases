import { useGatewaySettings } from "../account/queries";
import { ContactChannelSummary } from "../support/contact/ContactChannelSummary";
import { LegacyContactCard } from "../support/contact/LegacyContactCard";
import { usableChannels } from "../support/contact/contactChannels";

/**
 * 账号页的「联系客服」：站长配了联系渠道时列出前两个（可以直接复制）和「查看全部」
 * （打开联系客服对话框）；没配渠道时照旧显示站长写的那段联系方式文字；都没有时不显示。
 */
export function ContactSupportCard() {
  const settings = useGatewaySettings().data;
  const channels = usableChannels(settings?.contactChannels);
  if (channels.length > 0) {
    return (
      <ContactChannelSummary
        channels={channels}
        hours={settings?.contactServiceHours?.trim() ?? ""}
      />
    );
  }
  return <LegacyContactCard contact={settings?.contactInfo ?? ""} />;
}
