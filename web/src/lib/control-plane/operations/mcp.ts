import type {
  McpApprovedSourceOut,
  McpParamSpecOut,
  McpRuntimeStateOut,
  McpSecretSlotSpecOut,
  McpServiceDraftCreate,
  McpServiceDraftListOut,
  McpServiceDraftOut,
  McpServiceDraftUpdate,
  McpSourceCatalogOut,
} from "@/generated/contract";

import type { OperationOptions } from "../types";

/** Managed MCP admin catalog/draft wire shapes (ticket 03). */
export type McpApprovedSource = McpApprovedSourceOut;
export type McpParamSpec = McpParamSpecOut;
export type McpSecretSlotSpec = McpSecretSlotSpecOut;
export type McpRuntimeState = McpRuntimeStateOut;
export type McpSourceCatalog = McpSourceCatalogOut;
export type McpServiceDraft = McpServiceDraftOut;
export type McpServiceDraftList = McpServiceDraftListOut;
export type McpDraftCreateBody = McpServiceDraftCreate;
export type McpDraftUpdateBody = McpServiceDraftUpdate;

/** Admin-only MCP source catalog and disabled service drafts; never secrets/enable/use. */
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
}
