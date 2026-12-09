"""week3_schema

Revision ID: 003_week3_schema
Revises: 002_week2_schema
Create Date: 2026-11-18 00:00:00.000000

"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '003_week3_schema'
down_revision: Union[str, None] = '002_week2_schema'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('exam_sessions', sa.Column('expires_at', sa.DateTime(timezone=True), nullable=True))
    op.add_column('exam_sessions', sa.Column('submitted_at', sa.DateTime(timezone=True), nullable=True))
    op.add_column('exam_sessions', sa.Column('submission_status', sa.String(length=50), nullable=False, server_default='not_submitted'))
    op.add_column('exam_sessions', sa.Column('total_score', sa.Float(), nullable=True))
    op.add_column('answers', sa.Column('thumbnail_path', sa.String(length=500), nullable=True))


def downgrade() -> None:
    op.drop_column('answers', 'thumbnail_path')
    op.drop_column('exam_sessions', 'total_score')
    op.drop_column('exam_sessions', 'submission_status')
    op.drop_column('exam_sessions', 'submitted_at')
    op.drop_column('exam_sessions', 'expires_at')

