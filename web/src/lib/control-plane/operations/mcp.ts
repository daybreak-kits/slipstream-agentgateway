import type {
  McpApprovedSourceOut,
  McpAudienceOptionsOut,
  McpAudienceRoleOptionOut,
  McpAudienceUpdateIn,
  McpAudienceUserOptionOut,
  McpLifecycleActionIn,
  McpObservedToolOut,
  McpParamSpecOut,
  McpRuntimeStateOut,
  McpSecretBindingChangeIn,
  McpSecretBindingOut,
  McpSecretBindingsUpdate,
  McpSecretSlotSpecOut,
  McpServiceDraftCreate,
  McpServiceDeleteOut,
  McpServiceDraftListOut,
  McpServiceDraftOut,
  McpServiceDraftUpdate,
  McpServiceObservationOut,
  McpSourceCatalogOut,
} from "@/generated/contract";

import type { OperationOptions } from "../types";

/** Managed MCP admin catalog/draft/redacted secret-binding wire shapes (tickets 03/04). */
export type McpApprovedSource = McpApprovedSourceOut;
export type McpParamSpec = McpParamSpecOut;
export type McpSecretSlotSpec = McpSecretSlotSpecOut;
export type McpSecretBinding = McpSecretBindingOut;
export type McpSecretBindingChange = McpSecretBindingChangeIn;
export type McpSecretBindingsWriteBody = McpSecretBindingsUpdate;
export type McpRuntimeState = McpRuntimeStateOut;
export type McpSourceCatalog = McpSourceCatalogOut;
export type McpServiceDraft = McpServiceDraftOut;
export type McpServiceDraftList = McpServiceDraftListOut;
export type McpDraftCreateBody = McpServiceDraftCreate;
export type McpDraftUpdateBody = McpServiceDraftUpdate;
export type McpLifecycleActionBody = McpLifecycleActionIn;
export type McpObservedTool = McpObservedToolOut;
export type McpServiceObservation = McpServiceObservationOut;
export type McpServiceDeleteResult = McpServiceDeleteOut;
export type McpAudienceOptions = McpAudienceOptionsOut;
export type McpAudienceRoleOption = McpAudienceRoleOptionOut;
export type McpAudienceUserOption = McpAudienceUserOptionOut;
export type McpAudienceUpdateBody = McpAudienceUpdateIn;

/** Admin-only MCP catalog/draft/binding/lifecycle; no secret read/decrypt or end-user consumption method. */
export interface McpOperations {
  /** GET /api/v1/mcp/admin/sources：runtime capability + approved source metadata. */
  sourceCatalog(options?: OperationOptions): Promise<McpSourceCatalogOut>;
  /** GET /api/v1/mcp/admin/services：existing disabled draft records. */
  listDrafts(options?: OperationOptions): Promise<McpServiceDraftListOut>;
  /** GET /api/v1/mcp/admin/services/{id}. */
  getDraft(id: string, options?: OperationOptions): Promise<McpServiceDraftOut>;
  /** POST /api/v1/mcp/admin/services：validate against runtime catalog, save disabled v1. */
  createDraft(body: McpServiceDraftCreate): Promise<McpServiceDraftOut>;
  /** PATCH /api/v1/mcp/admin/services/{id}：version-protected edit. */
  updateDraft(id: string, body: McpServiceDraftUpdate): Promise<McpServiceDraftOut>;
  /** PUT /api/v1/mcp/admin/services/{id}/secret-bindings：explicit set/replace/revoke, metadata-only response. */
  applySecretBindings(id: string, body: McpSecretBindingsUpdate): Promise<McpServiceDraftOut>;
  /** POST /api/v1/mcp/admin/services/{id}/enable：prepare target instance and require fresh ready report. */
  enableService(id: string, body: McpLifecycleActionIn): Promise<McpServiceDraftOut>;
  /** POST /api/v1/mcp/admin/services/{id}/disable：persist disabled immediately, then recycle. */
  disableService(id: string, body: McpLifecycleActionIn): Promise<McpServiceDraftOut>;
  /** POST /api/v1/mcp/admin/services/{id}/cleanup：retry pending recycle and require runtime confirmation. */
  cleanupService(id: string, body: McpLifecycleActionIn): Promise<McpServiceDraftOut>;
  /** DELETE /api/v1/mcp/admin/services/{id}：delete only after disable, binding revoke and confirmed cleanup. */
  deleteService(id: string, body: McpLifecycleActionIn): Promise<McpServiceDeleteOut>;
  /** GET /api/v1/mcp/admin/audience-options：mcp:manage-only minimal role/user selector projection. */
  audienceOptions(options?: OperationOptions): Promise<McpAudienceOptionsOut>;
  /** PUT /api/v1/mcp/admin/services/{id}/audience：versioned audience replace; never restarts runtime or touches secrets. */
  updateAudience(id: string, body: McpAudienceUpdateIn): Promise<McpServiceDraftOut>;
}
