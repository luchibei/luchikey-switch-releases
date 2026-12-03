/** 优惠券：我的优惠券、充值时选券与试算。键都在 `luchikey.coupons.*` 下。 */
type Messages = { [key: string]: string | Messages };

const zh: Messages = {
  coupons: {
    title: "优惠券",
  },
};

const zhTW: Messages = {
  coupons: {
    title: "優惠券",
  },
};

const en: Messages = {
  coupons: {
    title: "Coupons",
  },
};

export const COUPONS_MESSAGES = { zh, "zh-TW": zhTW, en } as const;
