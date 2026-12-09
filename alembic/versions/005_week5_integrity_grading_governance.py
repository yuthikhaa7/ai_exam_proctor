"""week5_integrity_grading_governance

Revision ID: 005_week5_integrity_grading_governance
Revises: 004_week4_schema
Create Date: 2026-12-08 00:00:00.000000

"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '005_week5_integrity_grading_governance'
down_revision: Union[str, None] = '004_week4_schema'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    is_postgres = bind.dialect.name == "postgresql"

    # 1. Extend proctor_event_type_enum on PostgreSQL
    if is_postgres:
        op.execute(sa.text("ALTER TYPE proctor_event_type_enum ADD VALUE IF NOT EXISTS 'window_blur'"))

    # 2. Update exam_sessions for per-activity warning tracking, consent/precheck, and human proctor review
    op.add_column('exam_sessions', sa.Column('proctor_warning_counts', sa.JSON(), nullable=False, server_default='{}'))
    op.add_column('exam_sessions', sa.Column('termination_reason', sa.String(length=255), nullable=True))
    op.add_column('exam_sessions', sa.Column('terminated_activity', sa.String(length=100), nullable=True))
    op.add_column('exam_sessions', sa.Column('consent_accepted_at', sa.DateTime(timezone=True), nullable=True))
    op.add_column('exam_sessions', sa.Column('precheck_metadata', sa.JSON(), nullable=True))
    op.add_column('exam_sessions', sa.Column('proctor_review_status', sa.String(length=50), nullable=False, server_default='pending_review'))
    op.add_column('exam_sessions', sa.Column('proctor_review_notes', sa.Text(), nullable=True))
    op.add_column('exam_sessions', sa.Column('proctor_reviewed_by', sa.Integer(), nullable=True))
    op.add_column('exam_sessions', sa.Column('proctor_reviewed_at', sa.DateTime(timezone=True), nullable=True))
    if is_postgres:
        op.create_foreign_key(
            'fk_exam_sessions_proctor_reviewed_by_users',
            'exam_sessions',
            'users',
            ['proctor_reviewed_by'],
            ['id'],
            ondelete='SET NULL',
        )

    # 3. Update session_questions for per-question time tracking
    op.add_column('session_questions', sa.Column('time_spent_seconds', sa.Integer(), nullable=False, server_default='0'))

    # 4. Update results for structured rubric sub-scores and diagram annotations
    op.add_column('results', sa.Column('ai_rubric_scores', sa.JSON(), nullable=True))
    op.add_column('results', sa.Column('rubric_scores', sa.JSON(), nullable=True))
    op.add_column('results', sa.Column('diagram_annotations', sa.JSON(), nullable=True))

    # 5. Create grade_audit_logs (append-only immutable grade history)
    op.create_table(
        'grade_audit_logs',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('result_id', sa.Integer(), nullable=True),
        sa.Column('session_id', sa.Integer(), nullable=False),
        sa.Column('question_id', sa.Integer(), nullable=False),
        sa.Column('actor_id', sa.Integer(), nullable=True),
        sa.Column('action', sa.String(length=50), nullable=False),
        sa.Column('old_marks', sa.Float(), nullable=True),
        sa.Column('new_marks', sa.Float(), nullable=True),
        sa.Column('old_feedback', sa.Text(), nullable=True),
        sa.Column('new_feedback', sa.Text(), nullable=True),
        sa.Column('reason', sa.Text(), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(['result_id'], ['results.id'], ondelete='SET NULL'),
        sa.ForeignKeyConstraint(['session_id'], ['exam_sessions.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['question_id'], ['question_bank.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['actor_id'], ['users.id'], ondelete='SET NULL'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_grade_audit_logs_id'), 'grade_audit_logs', ['id'], unique=False)
    op.create_index(op.f('ix_grade_audit_logs_result_id'), 'grade_audit_logs', ['result_id'], unique=False)
    op.create_index(op.f('ix_grade_audit_logs_session_id'), 'grade_audit_logs', ['session_id'], unique=False)
    op.create_index(op.f('ix_grade_audit_logs_question_id'), 'grade_audit_logs', ['question_id'], unique=False)
    op.create_index(op.f('ix_grade_audit_logs_actor_id'), 'grade_audit_logs', ['actor_id'], unique=False)
    op.create_index(op.f('ix_grade_audit_logs_created_at'), 'grade_audit_logs', ['created_at'], unique=False)

    # 6. Create reevaluation_requests
    op.create_table(
        'reevaluation_requests',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('session_id', sa.Integer(), nullable=False),
        sa.Column('question_id', sa.Integer(), nullable=False),
        sa.Column('student_id', sa.Integer(), nullable=False),
        sa.Column('reason', sa.Text(), nullable=False),
        sa.Column('status', sa.String(length=30), nullable=False, server_default='pending'),
        sa.Column('resolution_notes', sa.Text(), nullable=True),
        sa.Column('resolved_by', sa.Integer(), nullable=True),
        sa.Column('resolved_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(['session_id'], ['exam_sessions.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['question_id'], ['question_bank.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['student_id'], ['users.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['resolved_by'], ['users.id'], ondelete='SET NULL'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_reevaluation_requests_id'), 'reevaluation_requests', ['id'], unique=False)
    op.create_index(op.f('ix_reevaluation_requests_session_id'), 'reevaluation_requests', ['session_id'], unique=False)
    op.create_index(op.f('ix_reevaluation_requests_question_id'), 'reevaluation_requests', ['question_id'], unique=False)
    op.create_index(op.f('ix_reevaluation_requests_student_id'), 'reevaluation_requests', ['student_id'], unique=False)
    op.create_index(op.f('ix_reevaluation_requests_status'), 'reevaluation_requests', ['status'], unique=False)
    op.create_index(op.f('ix_reevaluation_requests_created_at'), 'reevaluation_requests', ['created_at'], unique=False)


def downgrade() -> None:
    bind = op.get_bind()
    is_postgres = bind.dialect.name == "postgresql"

    op.drop_index(op.f('ix_reevaluation_requests_created_at'), table_name='reevaluation_requests')
    op.drop_index(op.f('ix_reevaluation_requests_status'), table_name='reevaluation_requests')
    op.drop_index(op.f('ix_reevaluation_requests_student_id'), table_name='reevaluation_requests')
    op.drop_index(op.f('ix_reevaluation_requests_question_id'), table_name='reevaluation_requests')
    op.drop_index(op.f('ix_reevaluation_requests_session_id'), table_name='reevaluation_requests')
    op.drop_index(op.f('ix_reevaluation_requests_id'), table_name='reevaluation_requests')
    op.drop_table('reevaluation_requests')

    op.drop_index(op.f('ix_grade_audit_logs_created_at'), table_name='grade_audit_logs')
    op.drop_index(op.f('ix_grade_audit_logs_actor_id'), table_name='grade_audit_logs')
    op.drop_index(op.f('ix_grade_audit_logs_question_id'), table_name='grade_audit_logs')
    op.drop_index(op.f('ix_grade_audit_logs_session_id'), table_name='grade_audit_logs')
    op.drop_index(op.f('ix_grade_audit_logs_result_id'), table_name='grade_audit_logs')
    op.drop_index(op.f('ix_grade_audit_logs_id'), table_name='grade_audit_logs')
    op.drop_table('grade_audit_logs')

    op.drop_column('results', 'diagram_annotations')
    op.drop_column('results', 'rubric_scores')
    op.drop_column('results', 'ai_rubric_scores')

    op.drop_column('session_questions', 'time_spent_seconds')

    if is_postgres:
        op.drop_constraint('fk_exam_sessions_proctor_reviewed_by_users', 'exam_sessions', type_='foreignkey')
    op.drop_column('exam_sessions', 'proctor_reviewed_at')
    op.drop_column('exam_sessions', 'proctor_reviewed_by')
    op.drop_column('exam_sessions', 'proctor_review_notes')
    op.drop_column('exam_sessions', 'proctor_review_status')
    op.drop_column('exam_sessions', 'precheck_metadata')
    op.drop_column('exam_sessions', 'consent_accepted_at')
    op.drop_column('exam_sessions', 'terminated_activity')
    op.drop_column('exam_sessions', 'termination_reason')
    op.drop_column('exam_sessions', 'proctor_warning_counts')
