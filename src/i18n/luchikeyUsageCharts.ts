/**
 * 账户用量趋势与分布图表的文案，并进 `luchikey.usageCharts.*`。
 * 三种语言的键和占位符必须一致（`tests/i18n/brand.test.ts` 检查）。
 */

type Messages = { [key: string]: string | Messages };

const zh: Messages = {
  usageCharts: {
    granularityLabel: "趋势粒度",
    hourTooLong: "超过 7 天只能按天看",
    breakdown: {
      showAll: "展开全部（{{count}} 项）",
      collapse: "收起",
      viewLabel: "分布的显示方式",
      viewBars: "条形",
      viewTable: "表格",
      colName: "名称",
      colRequests: "请求",
      colTokens: "Tokens",
      colActual: "实际花费",
      colStandard: "标准价",
    },
    series: {
      input: "输入",
      output: "输出",
      cacheWrite: "写缓存",
      cacheRead: "读缓存",
      cacheRate: "缓存命中率",
    },
    legendLabel: "显示哪些数据",
    keepOne: "至少保留一项",
    tip: {
      total: "合计 {{value}}",
      actual: "实际 {{value}}",
      standard: "标准 {{value}}",
      actualStandard: "实际 {{actual}} · 标准 {{standard}}",
      requests: "请求 {{value}}",
      cacheRate: "缓存命中率 {{value}}",
    },
    tableCaption: "趋势数据",
    models: {
      title: "模型消耗分布",
      rangeLabel: "模型分布时间范围",
      range7d: "近 7 天",
      range30d: "近 30 天",
      requests_one: "{{formatted}} 次请求",
      requests_other: "{{formatted}} 次请求",
      requests: "{{formatted}} 次请求",
      share: "{{percent}}%",
      empty: "所选时间范围内暂无模型使用记录",
      loadError: "模型消耗分布加载失败",
    },
  },
};

const zhTW: Messages = {
  usageCharts: {
    granularityLabel: "趨勢粒度",
    hourTooLong: "超過 7 天只能依天檢視",
    breakdown: {
      showAll: "展開全部（{{count}} 項）",
      collapse: "收合",
      viewLabel: "分佈顯示方式",
      viewBars: "長條",
      viewTable: "表格",
      colName: "名稱",
      colRequests: "請求",
      colTokens: "Tokens",
      colActual: "實際花費",
      colStandard: "標準價",
    },
    series: {
      input: "輸入",
      output: "輸出",
      cacheWrite: "寫快取",
      cacheRead: "讀快取",
      cacheRate: "快取命中率",
    },
    legendLabel: "顯示哪些資料",
    keepOne: "至少保留一項",
    tip: {
      total: "合計 {{value}}",
      actual: "實際 {{value}}",
      standard: "標準 {{value}}",
      actualStandard: "實際 {{actual}} · 標準 {{standard}}",
      requests: "請求 {{value}}",
      cacheRate: "快取命中率 {{value}}",
    },
    tableCaption: "趨勢資料",
    models: {
      title: "模型消耗分佈",
      rangeLabel: "模型分佈時間範圍",
      range7d: "近 7 天",
      range30d: "近 30 天",
      requests_one: "{{formatted}} 次請求",
      requests_other: "{{formatted}} 次請求",
      requests: "{{formatted}} 次請求",
      share: "{{percent}}%",
      empty: "所選時間範圍內暫無模型使用紀錄",
      loadError: "模型消耗分佈載入失敗",
    },
  },
};

const en: Messages = {
  usageCharts: {
    granularityLabel: "Trend granularity",
    hourTooLong: "Ranges over 7 days can only be shown by day",
    breakdown: {
      showAll: "Show all ({{count}})",
      collapse: "Collapse",
      viewLabel: "Breakdown view",
      viewBars: "Bars",
      viewTable: "Table",
      colName: "Name",
      colRequests: "Requests",
      colTokens: "Tokens",
      colActual: "Actual",
      colStandard: "Standard",
    },
    series: {
      input: "Input",
      output: "Output",
      cacheWrite: "Cache write",
      cacheRead: "Cache read",
      cacheRate: "Cache hit rate",
    },
    legendLabel: "Visible series",
    keepOne: "Keep at least one series",
    tip: {
      total: "Total {{value}}",
      actual: "Actual {{value}}",
      standard: "Standard {{value}}",
      actualStandard: "Actual {{actual}} · Standard {{standard}}",
      requests: "Requests {{value}}",
      cacheRate: "Cache hit rate {{value}}",
    },
    tableCaption: "Trend data",
    models: {
      title: "Model usage breakdown",
      rangeLabel: "Model breakdown range",
      range7d: "7 days",
      range30d: "30 days",
      requests_one: "{{formatted}} req",
      requests_other: "{{formatted}} reqs",
      requests: "{{formatted}} reqs",
      share: "{{percent}}%",
      empty: "No model usage in this range",
      loadError: "Failed to load model usage breakdown",
    },
  },
};

export const USAGE_CHARTS_MESSAGES = {
  zh,
  "zh-TW": zhTW,
  en,
} as const;
