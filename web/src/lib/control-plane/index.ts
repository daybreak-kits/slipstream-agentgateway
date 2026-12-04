/**
 * 用户平台组合根（W4 票04）：页面/组件/hooks 只 import 这里，不直接碰 HTTP。
 *
 * 只有 HTTP adapter 打真实 /api/v1 API；页面不存在 useMock 分支。
 */

import { createHttpControlPlane } from "./http-adapter";
import type { ControlPlane } from "./operations";

export const controlPlane: ControlPlane = createHttpControlPlane();

export { API_BASE, API_BASE_LABEL } from "./http-adapter";
export { ApiError } from "./errors";
export type { ControlPlane };
