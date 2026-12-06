/**
 * 风格 D（卡包）的组件套件：只管样子，不取数据。颜色全部来自 theme.css 的 --lk-* 变量，
 * 深浅两种主题都成立；样式里 Tailwind 管不了的部分（多层阴影、渐变、纹样）在 kit.css。
 * 组件清单见 luchikey/REDESIGN.md 第五节，参数见各文件里 Props 的注释。
 * 这里只转出页面用得上的类型；其余 Props 类型需要时从组件文件里直接引。
 */
export { BarChart } from "./BarChart";
export { ChipGroup, type ChipOption } from "./ChipGroup";
export { CODE_DIGITS, CodeInput } from "./CodeInput";
export { DashedAddRow } from "./DashedAddRow";
export {
  DialogActions,
  DialogHeading,
  FieldError,
  FormErrorAlert,
  NARROW_DIALOG_CLASS,
} from "./DialogParts";
export { IconCircleButton } from "./IconCircleButton";
export { KeyCardFace } from "./KeyCardFace";
export { LineChart, type LinePoint } from "./LineChart";
export { MemberCard } from "./MemberCard";
export { MemberCardMeter } from "./MemberCardParts";
export { PasswordInput } from "./PasswordInput";
export { PillButton, type PillVariant } from "./PillButton";
export { QuotaBar } from "./QuotaBar";
export { RoundBadge } from "./RoundBadge";
export {
  SegmentedSwitch,
  type SegmentedOption,
  type SegmentedSwitchProps,
} from "./SegmentedSwitch";
export { SendCodeButton } from "./SendCodeButton";
export { SheetHeader } from "./SheetHeader";
export { StatTile, type StatHintTone } from "./StatTile";
export { StatusPill } from "./StatusPill";
export { StatusLegend, StatusStrip, type StatusStripCell } from "./StatusStrip";
export { ToolGlyph, ToolMark } from "./ToolMark";
export { FIELD_CLASS, FIELD_LABEL_CLASS } from "./fieldStyles";
export {
  clampPercent,
  isImeComposing,
  keyToneForPlatform,
  maskEmail,
} from "./helpers";
export { useCopyFeedback } from "./useCopyFeedback";
export type { BadgeTone, KeyTone, KitIcon, StatusTone } from "./types";
