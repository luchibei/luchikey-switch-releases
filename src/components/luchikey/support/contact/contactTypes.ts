/**
 * 打开「联系客服」时带上的上下文：用户在哪儿遇到了什么问题。对话框把它显示在顶部，
 * 复制联系方式、提交工单时一并带上，客服不用再问一遍。
 */
export interface ContactContext {
  /** 一句话说明遇到的问题（如「充值失败」「登录失败」）；没有时是普通的联系客服 */
  readonly topic?: string;
  /** 细节：错误提示、错误码、订单号……（复制、提交工单时附上） */
  readonly detail?: string;
}
