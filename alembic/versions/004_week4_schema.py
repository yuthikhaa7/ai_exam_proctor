"""week4_schema

Revision ID: 004_week4_schema
Revises: 003_week3_schema
Create Date: 2026-11-23 00:00:00.000000

"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '004_week4_schema'
down_revision: Union[str, None] = '003_week3_schema'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # 1. Update exams
    op.add_column('exams', sa.Column('results_published', sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column('exams', sa.Column('enable_partial_marking', sa.Boolean(), nullable=False, server_default=sa.false()))

    # 2. Update exam_sessions
    op.add_column('exam_sessions', sa.Column('suspicion_score', sa.Integer(), nullable=False, server_default='0'))

    # 3. Update answers
    op.add_column('answers', sa.Column('extracted_text', sa.Text(), nullable=True))

    # 4. Update results
    op.add_column('results', sa.Column('ai_suggested_marks', sa.Float(), nullable=True))
    op.add_column('results', sa.Column('ai_feedback', sa.Text(), nullable=True))
    op.add_column('results', sa.Column('ai_justification', sa.Text(), nullable=True))
    op.add_column('results', sa.Column('ai_key_points_matched', sa.JSON(), nullable=True))
    op.add_column('results', sa.Column('ai_key_points_missed', sa.JSON(), nullable=True))
    op.add_column('results', sa.Column('is_finalized', sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade() -> None:
    op.drop_column('results', 'is_finalized')
    op.drop_column('results', 'ai_key_points_missed')
    op.drop_column('results', 'ai_key_points_matched')
    op.drop_column('results', 'ai_justification')
    op.drop_column('results', 'ai_feedback')
    op.drop_column('results', 'ai_suggested_marks')

    op.drop_column('answers', 'extracted_text')

    op.drop_column('exam_sessions', 'suspicion_score')

    op.drop_column('exams', 'enable_partial_marking')
    op.drop_column('exams', 'results_published')
