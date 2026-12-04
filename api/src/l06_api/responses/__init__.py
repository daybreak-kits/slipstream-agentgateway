"""Response models for the control-plane API (the wire contract).

Routers declare response_model= with a class from this package so FastAPI
publishes the shape in /openapi.json; ops/contract/gen_ts.py turns that into
web/src/generated/contract.ts. Nothing here is imported by the service layer:
these models describe the wire, they do not own behaviour.

Split by router domain (upstreams, models, apikeys, meta, ops, policies,
billing) and keep one model per response shape. Shared, domain-free shapes live
in common.
"""
