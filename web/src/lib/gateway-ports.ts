/**
 * 网关地址默认端口（前端唯一来源）。
 *
 * 基座网关数据面端口由当前部署的适配器提供，页面一律读 GET /api/v1/connection
 * 的 default_port，不在这里写死；本模块只放两类「没有接口可读」的事实：
 * 管理接口的本机回退端口（部署事实，见 ADR-048），以及演示模式夹具的确定性初值。
 */

/** 管理接口的本机默认端口；与后端 gateway_addresses.ADMIN_DEFAULT_PORT 保持一致。 */
export const ADMIN_DEFAULT_PORT = 15000;

/** 管理接口的本机回退地址（不含 scheme）；仅演示夹具使用。 */
export const ADMIN_LOCAL_FALLBACK = "127.0.0.1:" + ADMIN_DEFAULT_PORT;

/** 演示模式夹具的适配器端口；仅供 mock，页面一律读 GET /api/v1/connection 的 default_port。 */
export const ADAPTER_DEFAULT_PORT = 3600;
