import { invoke } from "@tauri-apps/api/core";

/** 二维码点阵（后端 `relay_qr` 用 qrcodegen 在本机生成，不经过任何网站） */
export interface QrMatrix {
  /** 每边多少格（不含留白） */
  size: number;
  /** SVG 路径：深色格子，一格一个单位 */
  path: string;
}

export const qrApi = {
  matrix: (text: string): Promise<QrMatrix> => invoke("relay_qr", { text }),
};
