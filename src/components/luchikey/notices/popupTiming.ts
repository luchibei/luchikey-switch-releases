/** 公告弹窗的节奏（单独放一个文件：测试里换成 0，不用等） */

/** 登录后（或启动时已经登录）先等一会儿再弹第一条：让主界面先出来 */
export const FIRST_POPUP_DELAY_MS = 1500;
/** 关掉一条后隔一下再弹下一条，看得出是新的一条 */
export const NEXT_POPUP_DELAY_MS = 400;
/** 窗口在后台、或者开着别的对话框时，隔多久再看一次能不能弹 */
export const POPUP_RECHECK_MS = 1000;
/** 用户刚点过、按过键或滚过页面后，至少等这么久再弹 */
export const POPUP_IDLE_MS = 3000;
