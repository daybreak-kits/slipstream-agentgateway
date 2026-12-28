"""0016 stable ownership for auto-generated public aliases (audit A14).

public_models gains auto_source_upstream_model_id -> upstream_models.id (SET NULL).
The direct-call auto alias is now bound to its original upstream model by this
key; mutable `<upstream>/<model>` names are only the public URL.

Backfill is deliberately conservative: only legacy auto_generated rows whose
current name is exactly <their upstream name>/<their model name> and which have
exactly one member pointing at that existing upstream model are provably the old
direct alias. Rows already renamed, multi-member, member-less or pointing to a
missing model stay NULL and are treated as custom/operator-managed; they are
never auto-renamed, appended to, pruned or toggled after upgrade.

Revision ID: 0016
Revises: 0015
Create Date: 2026-12-28
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None

TABLE = "public_models"
COLUMN = "auto_source_upstream_model_id"
FK_NAME = "fk_public_models_auto_source_upstream_model_id"
INDEX_NAME = "ix_public_models_auto_source_upstream_model_id"


def _backfill_deterministic_auto_aliases() -> None:
    bind = op.get_bind()
    public = sa.table(
        TABLE,
        sa.column("id", sa.String),
        sa.column("name", sa.String),
        sa.column("auto_generated", sa.Boolean),
        sa.column(COLUMN, sa.String),
    )
    targets = sa.table(
        "model_targets",
        sa.column("public_model_id", sa.String),
        sa.column("upstream_model_id", sa.String),
    )
    models = sa.table(
        "upstream_models",
        sa.column("id", sa.String),
        sa.column("upstream_id", sa.String),
        sa.column("name", sa.String),
    )
    upstreams = sa.table(
        "upstreams",
        sa.column("id", sa.String),
        sa.column("name", sa.String),
    )
    members_by_public: dict[str, list[str]] = {}
    for public_id, upstream_model_id in bind.execute(
        sa.select(targets.c.public_model_id, targets.c.upstream_model_id)
    ).all():
        members_by_public.setdefault(public_id, []).append(upstream_model_id)
    expected_name_by_model = {
        model_id: f"{upstream_name}/{model_name}"
        for model_id, upstream_name, model_name in bind.execute(
            sa.select(models.c.id, upstreams.c.name, models.c.name).select_from(
                models.join(upstreams, upstreams.c.id == models.c.upstream_id)
            )
        ).all()
    }
    for row in bind.execute(
        sa.select(public.c.id, public.c.name, public.c.auto_generated).where(
            public.c.auto_generated.is_(True), public.c[COLUMN].is_(None)
        )
    ).all():
        member_ids = members_by_public.get(row.id, [])
        if len(member_ids) != 1:
            continue
        owner_id = member_ids[0]
        if expected_name_by_model.get(owner_id) != row.name:
            continue
        bind.execute(public.update().where(public.c.id == row.id).values({COLUMN: owner_id}))


def upgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name == "sqlite":
        with op.batch_alter_table(TABLE, recreate="always") as batch_op:
            batch_op.add_column(sa.Column(COLUMN, sa.String(length=64), nullable=True))
            batch_op.create_foreign_key(
                FK_NAME,
                "upstream_models",
                [COLUMN],
                ["id"],
                ondelete="SET NULL",
            )
    else:
        op.add_column(TABLE, sa.Column(COLUMN, sa.String(length=64), nullable=True))
        op.create_foreign_key(
            FK_NAME,
            TABLE,
            "upstream_models",
            [COLUMN],
            ["id"],
            ondelete="SET NULL",
        )
    op.create_index(INDEX_NAME, TABLE, [COLUMN], unique=False)
    _backfill_deterministic_auto_aliases()


def downgrade() -> None:
    op.drop_index(INDEX_NAME, table_name=TABLE)
    bind = op.get_bind()
    if bind.dialect.name == "sqlite":
        with op.batch_alter_table(TABLE, recreate="always") as batch_op:
            batch_op.drop_constraint(FK_NAME, type_="foreignkey")
            batch_op.drop_column(COLUMN)
    else:
        op.drop_constraint(FK_NAME, TABLE, type_="foreignkey")
        op.drop_column(TABLE, COLUMN)
