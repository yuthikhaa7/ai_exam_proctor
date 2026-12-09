"""week2_schema

Revision ID: 002_week2_schema
Revises: 001_initial_schema
Create Date: 2026-11-11 00:00:00.000000

"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '002_week2_schema'
down_revision: Union[str, None] = '001_initial_schema'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    is_postgres = bind.dialect.name == "postgresql"

    # 1. Update question_type_enum if running on PostgreSQL
    if is_postgres:
        new_types = ['mcq', 'multi_select', 'short_answer', 'long_answer', 'image_upload']
        for t in new_types:
            op.execute(sa.text(f"ALTER TYPE question_type_enum ADD VALUE IF NOT EXISTS '{t}'"))

    # 2. Add question_distribution to exams
    op.add_column('exams', sa.Column('question_distribution', sa.JSON(), nullable=True))

    # 3. Create session_questions table
    op.create_table(
        'session_questions',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('session_id', sa.Integer(), nullable=False),
        sa.Column('question_id', sa.Integer(), nullable=False),
        sa.Column('sequence', sa.Integer(), nullable=False, server_default='1'),
        sa.ForeignKeyConstraint(['question_id'], ['question_bank.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['session_id'], ['exam_sessions.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('session_id', 'question_id', name='uq_session_question'),
        sa.UniqueConstraint('session_id', 'sequence', name='uq_session_sequence')
    )
    op.create_index(op.f('ix_session_questions_id'), 'session_questions', ['id'], unique=False)
    op.create_index(op.f('ix_session_questions_session_id'), 'session_questions', ['session_id'], unique=False)
    op.create_index(op.f('ix_session_questions_question_id'), 'session_questions', ['question_id'], unique=False)


def downgrade() -> None:
    op.drop_index(op.f('ix_session_questions_question_id'), table_name='session_questions')
    op.drop_index(op.f('ix_session_questions_session_id'), table_name='session_questions')
    op.drop_index(op.f('ix_session_questions_id'), table_name='session_questions')
    op.drop_table('session_questions')
    op.drop_column('exams', 'question_distribution')

