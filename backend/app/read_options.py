"""Relationship loading for HTTP responses. Keep write/locking queries independent."""

from sqlalchemy.orm import joinedload, selectinload

from .models import (
    AgentConversation, AgentMessage, Endpoint, Favorite, Run, Skill,
    SkillEnvironmentBinding, SkillVersion, User, WorkflowJob, WorkflowJobSkill,
)

# Join scalar references, batch collections separately to avoid multiplying
# the rows of every step by the rows of every event, file and artifact.
JOB_READ = (
    joinedload(WorkflowJob.skill).load_only(Skill.name),
    joinedload(WorkflowJob.skill_version).load_only(SkillVersion.version),
    joinedload(WorkflowJob.memory),
    joinedload(WorkflowJob.model_selection),
    joinedload(WorkflowJob.prompt_message),
    selectinload(WorkflowJob.steps),
    selectinload(WorkflowJob.input_files),
    selectinload(WorkflowJob.artifacts),
    selectinload(WorkflowJob.events),
    selectinload(WorkflowJob.skill_bindings).options(
        joinedload(WorkflowJobSkill.skill).load_only(Skill.name),
        joinedload(WorkflowJobSkill.skill_version).load_only(SkillVersion.version),
    ),
)

CONVERSATION_DETAIL = selectinload(AgentConversation.messages).options(
    selectinload(AgentMessage.files),
    selectinload(AgentMessage.job).options(*JOB_READ),
)

RUN_READ = (
    joinedload(Run.skill).load_only(Skill.name),
    joinedload(Run.skill_version).load_only(SkillVersion.version),
    joinedload(Run.endpoint).load_only(Endpoint.slug),
)

_SKILL_METADATA = (
    joinedload(Skill.owner).load_only(User.display_name),
    selectinload(Skill.favorites).load_only(Favorite.id),
)

# Lists need version ordering and publication status, never the full SKILL.md.
SKILL_LIST = (
    *_SKILL_METADATA,
    selectinload(Skill.versions).load_only(SkillVersion.version, SkillVersion.status),
)

_PREPARATION = joinedload(SkillVersion.environment_binding).selectinload(
    SkillEnvironmentBinding.environment
)
SKILL_DETAIL = (*_SKILL_METADATA, selectinload(Skill.versions).options(_PREPARATION))
VERSION_READ = (joinedload(SkillVersion.skill).load_only(Skill.name), _PREPARATION)
