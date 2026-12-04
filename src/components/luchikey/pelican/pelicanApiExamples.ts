import { EDITION } from "@/config/edition";

/**
 * 「作品 API」对话框里的地址和 curl 示例（纯函数，好测）。示例里只放占位符，绝不填用户真实的
 * Key；地址用直连的网关域名（sub2api.luchikey.com 不能换成 CDN 域名）。应用自己不调用这两个
 * 公共接口。写法照网页的 PelicanShowcaseApiDialog：多行、带 --compressed，条件请求用单引号包住
 * If-None-Match（ETag 原值里有双引号）。
 */
export const PELICAN_API_KEY_PLACEHOLDER = "YOUR_API_KEY";
export const PELICAN_ETAG_PLACEHOLDER = "YOUR_ETAG";
export const PELICAN_ITEM_ID_PLACEHOLDER = "RESULT_ID";

const MANIFEST_PATH = "/api/v1/public/pelican-showcase";
/** 续行：反斜杠加换行（bash、zsh、Git Bash） */
const CONTINUE_LINE = ` ${String.fromCharCode(92)}\n`;

export type PelicanApiExampleKey = "manifest" | "item" | "cache";

export interface PelicanApiExample {
  key: PelicanApiExampleKey;
  command: string;
}

/** 两个地址：清单，和单个作品（{id} 是模板，显示用） */
export function pelicanApiUrls(origin: string = EDITION.relayBaseUrl) {
  const manifest = `${origin}${MANIFEST_PATH}`;
  return { manifest, item: `${manifest}/items/{id}` };
}

function command(...lines: string[]): string {
  return lines.join(CONTINUE_LINE);
}

/** 三段示例：读清单、读单个作品、带 If-None-Match 的条件请求 */
export function pelicanApiExamples(
  origin: string = EDITION.relayBaseUrl,
): readonly PelicanApiExample[] {
  const { manifest } = pelicanApiUrls(origin);
  const auth = `  -H "Authorization: Bearer ${PELICAN_API_KEY_PLACEHOLDER}"`;
  return [
    {
      key: "manifest",
      command: command("curl --compressed -i", auth, `  "${manifest}"`),
    },
    {
      key: "item",
      // curl 会把 {id} 当成网址通配展开，所以示例里用 RESULT_ID 占位
      command: command(
        "curl --compressed -sS",
        auth,
        `  "${manifest}/items/${PELICAN_ITEM_ID_PLACEHOLDER}"`,
      ),
    },
    {
      key: "cache",
      command: command(
        "curl --compressed -i",
        auth,
        `  -H 'If-None-Match: ${PELICAN_ETAG_PLACEHOLDER}'`,
        `  "${manifest}"`,
      ),
    },
  ];
}
