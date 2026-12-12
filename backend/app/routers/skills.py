from __future__ import annotations

from copy import deepcopy
from io import BytesIO

from fastapi import APIRouter, Depends, File, HTTPException, Response, UploadFile, status
from fastapi.responses import StreamingResponse
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from ..config import settings
from ..database import get_db
from ..deps import current_user
from ..model_gateway import OpenAICompatibleGateway, get_model_gateway
from ..read_options import SKILL_DETAIL, SKILL_LIST
from ..models import AgentMessage, AgentRun, AgentRunEvent, Artifact, Conversation, ConversationMessage, Endpoint, Favorite, JobEvent, JobInputFile, JobStep, Role, Run, Skill, SkillVersion, User, VersionStatus, Visibility, WorkflowEndpointRequest, WorkflowJob, WorkflowJobModel, WorkflowJobPrompt, WorkflowJobSkill, WorkspaceFile
from ..schemas import Message, SkillCreate, SkillDetail, SkillPackageAnalysis, SkillRead, SkillVisibilityUpdate, VersionRead
from ..services import add_audit, get_skill_or_none, latest_version, skill_read
from ..skill_analysis import analyze_package
from ..skill_package import PackageValidationError, validate_skill_package
from ..environment_preparation import (
    analyze_version_environment,
    bind_version_environment,
    enqueue_environment,
    require_ready_version,
)
from ..runtime_profile import detect_runtime_profile
from ..storage import storage


router = APIRouter(tags=["skills"])


def _can_manage(skill: Skill, user: User) -> bool:
    return skill.owner_id == user.id or user.role in (Role.ADMIN, Role.SUPER_ADMIN)


def _available_skill_slug(db: Session, preferred: str) -> str:
    if db.scalar(select(Skill.id).where(Skill.slug == preferred)) is None:
        return preferred
    for index in range(2, 10_000):
        suffix = f"-{index}"
        stem = preferred[: 80 - len(suffix)].rstrip("-")
        candidate = f"{stem}{suffix}"
        if db.scalar(select(Skill.id).where(Skill.slug == candidate)) is None:
            return candidate
    raise HTTPException(status_code=409, detail="无法生成可用的 Skill 唯一标识，请手动修改")


@router.get("/community/skills", response_model=list[SkillRead])
def community_skills(
    query: str | None = None,
    category: str | None = None,
    db: Session = Depends(get_db),
) -> list[SkillRead]:
    skills = db.scalars(
        select(Skill).options(*SKILL_LIST)
        .where(Skill.visibility == Visibility.PUBLIC).order_by(Skill.updated_at.desc())
    ).all()
    result = []
    for skill in skills:
        if not latest_version(skill, published_only=True):
            continue
        if category and skill.category != category:
            continue
        if query:
            needle = query.casefold()
            if needle not in f"{skill.name} {skill.summary} {skill.description}".casefold():
                continue
        result.append(skill_read(skill))
    return result


@router.get("/community/skills/{slug}", response_model=SkillDetail)
def community_skill(slug: str, db: Session = Depends(get_db)) -> SkillDetail:
    skill = db.scalar(
        select(Skill).options(*SKILL_DETAIL)
        .where(Skill.slug == slug, Skill.visibility == Visibility.PUBLIC)
    )
    if skill is None:
        raise HTTPException(status_code=404, detail="Skill not found")
    versions = [item for item in skill.versions if item.status == VersionStatus.PUBLISHED]
    if not versions:
        raise HTTPException(status_code=404, detail="Skill not found")
    return SkillDetail(**skill_read(skill).model_dump(), versions=versions)


@router.get("/skills/mine", response_model=list[SkillRead])
def my_skills(
    user: User = Depends(current_user), db: Session = Depends(get_db)
) -> list[SkillRead]:
    skills = db.scalars(
        select(Skill).options(*SKILL_LIST)
        .where(Skill.owner_id == user.id).order_by(Skill.updated_at.desc())
    ).all()
    return [skill_read(item) for item in skills]


@router.post("/skills", response_model=SkillRead, status_code=status.HTTP_201_CREATED)
def create_skill(
    payload: SkillCreate,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> SkillRead:
    if db.scalar(select(Skill).where(Skill.slug == payload.slug)):
        raise HTTPException(
            status_code=409,
            detail={
                "code": "SKILL_SLUG_CONFLICT",
                "message": "这个唯一标识已被使用，请更换后重试",
                "suggested_slug": _available_skill_slug(db, payload.slug),
            },
        )
    skill = Skill(owner_id=user.id, **payload.model_dump())
    db.add(skill)
    db.flush()
    add_audit(
        db,
        actor=user,
        action="skill.create",
        resource_type="skill",
        resource_id=skill.id,
        details={"slug": skill.slug, "visibility": skill.visibility.value},
    )
    db.commit()
    db.refresh(skill)
    return skill_read(skill)


@router.post("/skills/analyze-package", response_model=SkillPackageAnalysis)
async def analyze_skill_package(
    package: UploadFile = File(...),
    user: User = Depends(current_user),
    gateway: OpenAICompatibleGateway = Depends(get_model_gateway),
    db: Session = Depends(get_db),
) -> SkillPackageAnalysis:
    data = await package.read(settings.max_upload_bytes + 1)
    try:
        validated = validate_skill_package(data)
    except PackageValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    suggestion = await analyze_package(validated, gateway)
    preferred_slug = suggestion["slug"]
    available_slug = _available_skill_slug(db, preferred_slug)
    if available_slug != preferred_slug:
        suggestion["slug"] = available_slug
        suggestion["warnings"].append(
            f"唯一标识 {preferred_slug} 已被占用，已为本次新建建议 {available_slug}。"
        )
        owned = db.scalar(
            select(Skill.id).where(Skill.slug == preferred_slug, Skill.owner_id == user.id)
        )
        if owned is not None:
            suggestion["warnings"].append(
                "你已经拥有原标识对应的 Skill；如果这是同一能力的更新，也可以在原 Skill 中上传新版本。"
            )
    return SkillPackageAnalysis(
        **suggestion,
        version=validated.version,
        skill_type=validated.skill_type,
        package_format=validated.package_format,
    )


@router.get("/skills/{skill_id}", response_model=SkillDetail)
def get_owned_skill(
    skill_id: str,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> SkillDetail:
    statement = select(Skill).where(Skill.id == skill_id).options(*SKILL_DETAIL)
    if user.role not in (Role.ADMIN, Role.SUPER_ADMIN):
        statement = statement.where((Skill.owner_id == user.id) | (Skill.visibility == Visibility.PUBLIC))
    skill = db.scalar(statement)
    if skill is None:
        raise HTTPException(status_code=404, detail="Skill not found")
    versions = skill.versions
    if not _can_manage(skill, user):
        versions = [item for item in versions if item.status == VersionStatus.PUBLISHED]
        if not versions:
            raise HTTPException(status_code=404, detail="Skill not found")
    return SkillDetail(**skill_read(skill).model_dump(), versions=versions)


@router.patch("/skills/{skill_id}/visibility", response_model=SkillRead)
def update_skill_visibility(
    skill_id: str,
    payload: SkillVisibilityUpdate,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> SkillRead:
    skill = get_skill_or_none(db, skill_id)
    if skill is None or not _can_manage(skill, user):
        raise HTTPException(status_code=404, detail="Skill not found")
    if payload.visibility == Visibility.PUBLIC and not latest_version(skill, published_only=True):
        raise HTTPException(
            status_code=409,
            detail={
                "code": "PUBLISHED_VERSION_REQUIRED",
                "message": "至少需要一个审核通过的版本才能发布到社区",
            },
        )
    previous = skill.visibility
    skill.visibility = payload.visibility
    add_audit(
        db,
        actor=user,
        action="skill.community.publish" if payload.visibility == Visibility.PUBLIC else "skill.visibility.update",
        resource_type="skill",
        resource_id=skill.id,
        details={"from": previous.value, "to": payload.visibility.value},
    )
    db.commit()
    db.refresh(skill)
    return skill_read(skill)


@router.delete("/skills/{skill_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_skill(
    skill_id: str,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> Response:
    skill = get_skill_or_none(db, skill_id)
    if skill is None or (skill.owner_id != user.id and user.role != Role.SUPER_ADMIN):
        raise HTTPException(status_code=404, detail="Skill not found")

    package_paths = list(
        db.scalars(select(SkillVersion.package_path).where(SkillVersion.skill_id == skill.id))
    )
    version_count = len(package_paths)
    from ..environment_cleanup import request_environment_cleanup
    from ..models import SkillEnvironmentBinding
    environment_digests = list(db.scalars(select(SkillEnvironmentBinding.environment_digest).where(
        SkillEnvironmentBinding.version_id.in_(select(SkillVersion.id).where(SkillVersion.skill_id == skill.id)))))
    run_count = len(list(db.scalars(select(Run.id).where(Run.skill_id == skill.id))))
    endpoint_count = len(
        list(db.scalars(select(Endpoint.id).where(Endpoint.skill_id == skill.id)))
    )

    conversation_ids = select(Conversation.id).where(Conversation.skill_id == skill.id)
    workspace_paths = list(
        db.scalars(
            select(WorkspaceFile.storage_path).where(
                WorkspaceFile.conversation_id.in_(conversation_ids)
            )
        )
    )
    workflow_job_ids = set(
        db.scalars(select(WorkflowJob.id).where(WorkflowJob.skill_id == skill.id)).all()
    )
    workflow_job_ids.update(
        db.scalars(
            select(WorkflowJobSkill.job_id).where(WorkflowJobSkill.skill_id == skill.id)
        ).all()
    )
    workflow_job_ids = sorted(workflow_job_ids)
    affected_jobs = list(db.scalars(select(WorkflowJob).where(
        WorkflowJob.id.in_(workflow_job_ids)).with_for_update()))
    if any(job.status in {'RUNNING', 'PREPARING', 'PRODUCING_ARTIFACTS', 'VERIFYING'}
           for job in affected_jobs):
        raise HTTPException(status_code=409, detail="该 Skill 有未结束的任务，请结束任务后删除")
    endpoint_ids = list(
        db.scalars(select(Endpoint.id).where(Endpoint.skill_id == skill.id)).all()
    )
    job_input_paths = list(
        db.scalars(select(JobInputFile.storage_path).where(JobInputFile.job_id.in_(workflow_job_ids)))
    )
    artifact_paths = list(
        db.scalars(select(Artifact.storage_path).where(Artifact.job_id.in_(workflow_job_ids)))
    )
    workflow_job_count = len(workflow_job_ids)
    agent_run_ids = list(
        db.scalars(
            select(AgentRun.id).where(AgentRun.workflow_job_id.in_(workflow_job_ids))
        ).all()
    )
    db.execute(
        delete(ConversationMessage).where(
            ConversationMessage.conversation_id.in_(conversation_ids)
        )
    )
    db.execute(
        delete(WorkspaceFile).where(
            WorkspaceFile.conversation_id.in_(conversation_ids)
        )
    )
    db.execute(
        delete(WorkflowEndpointRequest).where(
            WorkflowEndpointRequest.endpoint_id.in_(endpoint_ids)
        )
    )
    db.execute(
        delete(WorkflowEndpointRequest).where(
            WorkflowEndpointRequest.job_id.in_(workflow_job_ids)
        )
    )
    db.execute(delete(Run).where(Run.skill_id == skill.id))
    db.execute(delete(Endpoint).where(Endpoint.skill_id == skill.id))
    db.execute(delete(AgentMessage).where(AgentMessage.job_id.in_(workflow_job_ids)))
    db.execute(delete(AgentRunEvent).where(AgentRunEvent.run_id.in_(agent_run_ids)))
    db.execute(delete(AgentRun).where(AgentRun.id.in_(agent_run_ids)))
    db.execute(delete(Artifact).where(Artifact.job_id.in_(workflow_job_ids)))
    db.execute(delete(JobInputFile).where(JobInputFile.job_id.in_(workflow_job_ids)))
    db.execute(delete(JobEvent).where(JobEvent.job_id.in_(workflow_job_ids)))
    db.execute(delete(JobStep).where(JobStep.job_id.in_(workflow_job_ids)))
    db.execute(delete(WorkflowJobModel).where(WorkflowJobModel.job_id.in_(workflow_job_ids)))
    db.execute(delete(WorkflowJobPrompt).where(WorkflowJobPrompt.job_id.in_(workflow_job_ids)))
    db.execute(delete(WorkflowJobSkill).where(WorkflowJobSkill.job_id.in_(workflow_job_ids)))
    db.execute(delete(WorkflowJob).where(WorkflowJob.id.in_(workflow_job_ids)))
    db.execute(delete(Conversation).where(Conversation.skill_id == skill.id))
    db.execute(delete(Favorite).where(Favorite.skill_id == skill.id))
    from ..models import SkillEnvironmentBinding
    db.execute(delete(SkillEnvironmentBinding).where(SkillEnvironmentBinding.version_id.in_(select(SkillVersion.id).where(SkillVersion.skill_id == skill.id))))
    db.execute(delete(SkillVersion).where(SkillVersion.skill_id == skill.id))
    request_environment_cleanup(db, environment_digests)
    db.execute(delete(Skill).where(Skill.id == skill.id))
    add_audit(
        db,
        actor=user,
        action="skill.delete",
        resource_type="skill",
        resource_id=skill.id,
        details={
            "slug": skill.slug,
            "versions_deleted": version_count,
            "runs_deleted": run_count,
            "endpoints_deleted": endpoint_count,
            "workflow_jobs_deleted": workflow_job_count,
        },
    )
    db.commit()

    for package_path in [*package_paths, *workspace_paths, *job_input_paths, *artifact_paths]:
        try:
            storage.delete(package_path)
        except OSError:
            # The database remains authoritative; an orphaned local blob can be cleaned later.
            pass
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/skills/{skill_id}/versions",
    response_model=VersionRead,
    status_code=status.HTTP_201_CREATED,
)
async def upload_version(
    skill_id: str,
    package: UploadFile = File(...),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> SkillVersion:
    skill = get_skill_or_none(db, skill_id)
    if skill is None or not _can_manage(skill, user):
        raise HTTPException(status_code=404, detail="Skill not found")
    data = await package.read(settings.max_upload_bytes + 1)
    try:
        validated = validate_skill_package(data)
    except PackageValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    resolved_version = validated.version
    if not validated.version_explicit:
        existing_versions = list(
            db.scalars(select(SkillVersion.version).where(SkillVersion.skill_id == skill.id))
        )
        parsed_versions = []
        for item in existing_versions:
            core = item.split("-", 1)[0].split("+", 1)[0]
            try:
                parsed_versions.append(tuple(int(part) for part in core.split(".")))
            except ValueError:
                continue
        if parsed_versions:
            major, minor, patch = max(parsed_versions)
            resolved_version = f"{major}.{minor}.{patch + 1}"

    existing = db.scalar(
        select(SkillVersion).where(
            SkillVersion.skill_id == skill.id,
            SkillVersion.version == resolved_version,
        )
    )
    if existing:
        raise HTTPException(status_code=409, detail="Version already exists")
    stored_manifest = deepcopy(validated.manifest)
    stored_manifest.setdefault("metadata", {})["version"] = resolved_version
    extension = stored_manifest.get("x-skillgo")
    if not isinstance(extension, dict):
        extension = {}
        stored_manifest["x-skillgo"] = extension
    extension["runtime"] = detect_runtime_profile(
        skill_md=validated.skill_md,
        manifest=stored_manifest,
        file_names=validated.file_names,
    )
    version = SkillVersion(
        skill_id=skill.id,
        created_by_id=user.id,
        version=resolved_version,
        status=VersionStatus.READY,
        skill_type=validated.skill_type,
        package_sha256=validated.sha256,
        package_path="pending",
        manifest=stored_manifest,
        skill_md=validated.skill_md,
        input_schema=validated.input_schema,
        output_schema=validated.output_schema,
        requested_permissions=validated.permissions,
    )
    db.add(version)
    db.flush()
    key = f"skill-packages/{skill.id}/{version.id}/{validated.sha256}.zip"
    version.package_path = storage.put(key, data)
    bind_version_environment(db, version, package=data)
    add_audit(
        db,
        actor=user,
        action="skill.version.upload",
        resource_type="skill_version",
        resource_id=version.id,
        details={
            "sha256": validated.sha256,
            "version": resolved_version,
            "package_format": validated.package_format,
        },
    )
    db.commit()
    db.refresh(version)
    return version


@router.post("/skills/{skill_id}/versions/{version_id}/submit", response_model=VersionRead)
def submit_version(
    skill_id: str,
    version_id: str,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> SkillVersion:
    skill = get_skill_or_none(db, skill_id)
    if skill is None or not _can_manage(skill, user):
        raise HTTPException(status_code=404, detail="Skill not found")
    version = db.get(SkillVersion, version_id)
    if version is None or version.skill_id != skill.id:
        raise HTTPException(status_code=404, detail="Version not found")
    if version.status not in (VersionStatus.READY, VersionStatus.REJECTED):
        raise HTTPException(status_code=409, detail="Version cannot be submitted")
    require_ready_version(version)
    version.status = VersionStatus.SUBMITTED
    version.review_note = None
    add_audit(
        db,
        actor=user,
        action="skill.version.submit",
        resource_type="skill_version",
        resource_id=version.id,
    )
    db.commit()
    db.refresh(version)
    return version


@router.post("/skills/{skill_id}/favorite", response_model=Message)
def favorite_skill(
    skill_id: str,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> Message:
    skill = get_skill_or_none(db, skill_id)
    if skill is None or skill.visibility != Visibility.PUBLIC or not latest_version(skill, True):
        raise HTTPException(status_code=404, detail="Skill not found")
    existing = db.scalar(
        select(Favorite).where(Favorite.user_id == user.id, Favorite.skill_id == skill.id)
    )
    if existing is None:
        db.add(Favorite(user_id=user.id, skill_id=skill.id))
        add_audit(
            db,
            actor=user,
            action="skill.favorite",
            resource_type="skill",
            resource_id=skill.id,
        )
        db.commit()
        return Message(message="Skill saved")
    return Message(message="Skill already saved")


@router.get("/skills/{skill_id}/versions/{version_id}/download")
def download_version(
    skill_id: str,
    version_id: str,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> Response:
    skill = get_skill_or_none(db, skill_id)
    version = db.get(SkillVersion, version_id)
    if skill is None or version is None or version.skill_id != skill.id:
        raise HTTPException(status_code=404, detail="Version not found")
    allowed = _can_manage(skill, user) or (
        skill.visibility == Visibility.PUBLIC and version.status == VersionStatus.PUBLISHED
    )
    if not allowed:
        raise HTTPException(status_code=404, detail="Version not found")
    if not settings.skill_package_download_enabled:
        raise HTTPException(status_code=403, detail="Skill package download is disabled")
    data = storage.read(version.package_path)
    add_audit(
        db,
        actor=user,
        action="skill.version.download",
        resource_type="skill_version",
        resource_id=version.id,
    )
    db.commit()
    filename = f"{skill.slug}-{version.version}.zip"
    return StreamingResponse(
        BytesIO(data),
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.post("/skills/{skill_id}/versions/{version_id}/environment/retry", response_model=VersionRead)
def retry_environment(skill_id: str, version_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    skill = get_skill_or_none(db, skill_id)
    version = db.scalar(select(SkillVersion).where(SkillVersion.id == version_id).with_for_update())
    if skill is None or not _can_manage(skill, user) or version is None or version.skill_id != skill.id:
        raise HTTPException(status_code=404, detail="Version not found")
    binding = version.environment_binding
    if binding is None:
        bind_version_environment(db, version, package=storage.read(version.package_path))
    elif binding.environment.status == 'failed':
        from ..environment_cleanup import request_environment_cleanup
        env = binding.environment
        analysis, spec, error = analyze_version_environment(version, storage.read(version.package_path))
        if error is not None:
            raise HTTPException(status_code=409, detail=error)
        replacement = enqueue_environment(db, spec)
        binding.analysis = analysis
        if replacement.digest != env.digest:
            binding.environment = replacement
            request_environment_cleanup(db, [env.digest])
        env = replacement
        from sqlalchemy import update
        from ..models import PreparedEnvironment
        db.execute(update(PreparedEnvironment).where(PreparedEnvironment.digest == env.digest, PreparedEnvironment.status == 'failed').values(status='queued', error_message=None, attempt=None))
    add_audit(db, actor=user, action='skill.environment.retry', resource_type='skill_version', resource_id=version.id)
    db.commit()
    db.refresh(version)
    return version
