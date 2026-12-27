"""0014 OIDC 单点登录：配置、外部身份绑定、一次性授权流程状态（ADR-073）.

配置只有一行，客户端密钥只存密文；oidc_identities 的 (issuer, subject) 唯一指向
既有 users 行；oidc_flow_states 只存 state 哈希、短时过期且只能消费一次。

Revision ID: 0014
Revises: 0013
Create Date: 2026-12-28
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "oidc_config",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("issuer", sa.String(length=512), nullable=False, server_default=""),
        sa.Column("client_id", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("client_secret_enc", sa.Text(), nullable=False, server_default=""),
        sa.Column(
            "scopes",
            sa.String(length=255),
            nullable=False,
            server_default="openid profile email",
        ),
        sa.Column("metadata_json", sa.Text(), nullable=False, server_default="{}"),
        sa.Column("tested_at_ms", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("test_ok", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("test_fingerprint", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("test_error", sa.Text(), nullable=False, server_default=""),
        sa.Column("updated_at_ms", sa.BigInteger(), nullable=False, server_default="0"),
    )
    op.create_table(
        "oidc_identities",
        sa.Column("id", sa.String(length=64), primary_key=True),
        sa.Column("issuer", sa.String(length=512), nullable=False),
        sa.Column("subject", sa.String(length=255), nullable=False),
        sa.Column(
            "user_id",
            sa.String(length=64),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("last_login_at_ms", sa.BigInteger(), nullable=True),
        sa.UniqueConstraint("issuer", "subject", name="uq_oidc_identities_issuer_subject"),
    )
    op.create_index("ix_oidc_identities_user", "oidc_identities", ["user_id"])
    op.create_table(
        "oidc_flow_states",
        sa.Column("id", sa.String(length=64), primary_key=True),
        sa.Column("state_hash", sa.String(length=64), nullable=False),
        sa.Column("mode", sa.String(length=16), nullable=False, server_default="login"),
        sa.Column(
            "user_id",
            sa.String(length=64),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=True,
        ),
        sa.Column("nonce", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("code_verifier", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("redirect_uri", sa.String(length=512), nullable=False, server_default=""),
        sa.Column("issuer", sa.String(length=512), nullable=False, server_default=""),
        sa.Column("metadata_json", sa.Text(), nullable=False, server_default="{}"),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("expires_at_ms", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("consumed_at_ms", sa.BigInteger(), nullable=True),
        sa.UniqueConstraint("state_hash", name="uq_oidc_flow_states_state_hash"),
    )
    op.create_index("ix_oidc_flow_states_expires", "oidc_flow_states", ["expires_at_ms"])


def downgrade() -> None:
    op.drop_index("ix_oidc_flow_states_expires", table_name="oidc_flow_states")
    op.drop_table("oidc_flow_states")
    op.drop_index("ix_oidc_identities_user", table_name="oidc_identities")
    op.drop_table("oidc_identities")
    op.drop_table("oidc_config")
