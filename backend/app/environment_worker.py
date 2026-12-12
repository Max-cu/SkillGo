"""Dedicated trusted controller. Build containers never inherit controller credentials."""
import logging
import os
import secrets
import time
from datetime import timedelta
from uuid import uuid4
from packaging.requirements import Requirement
from packaging.utils import canonicalize_name

# The controller has no authentication endpoint and must not receive the API's
# signing key. Satisfy shared production config validation with an ephemeral,
# process-local key before importing settings; it is never passed to builders.
if __name__ == '__main__':
    os.environ['SKILLGO_JWT_SECRET'] = secrets.token_urlsafe(48)

from sqlalchemy import select, update
from .config import settings
from .database import SessionLocal, initialize_schema
from .models import PreparedEnvironment, SkillEnvironmentBinding, SkillVersion, utcnow
from .environment_builder import build_environment, probe_environment, python_build_requirements
from .environment_failures import transient_build_failure
from .environment_preparation import environment_spec
from .python_dependencies import requirements_satisfied

logger = logging.getLogger(__name__)

# Bound retries for temporary daemon/network failures within a claimed build.
MAX_TRANSIENT_RETRIES = 2
TRANSIENT_RETRY_DELAY_SECONDS = 5


class EnvironmentBuildLeaseLost(RuntimeError):
    pass


def renew_lease(digest, attempt) -> None:
    """Extend the build lease for an in-process retry so claim cleanup cannot
    reap the replacement containers as an expired attempt."""
    with SessionLocal() as db:
        result = db.execute(update(PreparedEnvironment).where(
            PreparedEnvironment.digest == digest,
            PreparedEnvironment.attempt == attempt,
            PreparedEnvironment.status.in_(['building', 'probing']),
            PreparedEnvironment.lease_until > utcnow(),
        ).values(status='building', lease_until=utcnow() + timedelta(
            seconds=settings.environment_build_seconds + 60)))
        db.commit()
        if not result.rowcount:
            raise EnvironmentBuildLeaseLost('Environment build lease lost')


def claim_environment():
    with SessionLocal() as db:
        # A crashed attempt is terminal, never allowed to overwrite a later retry.
        db.execute(update(PreparedEnvironment).where(
            PreparedEnvironment.status.in_(['building','probing']), PreparedEnvironment.lease_until < utcnow()
        ).values(status='failed', error_message='Environment builder lease expired; retry preparation', attempt=None))
        row = db.scalar(
            select(PreparedEnvironment)
            .where(PreparedEnvironment.status == 'queued')
            .order_by(PreparedEnvironment.created_at)
            .limit(1)
            .with_for_update(skip_locked=True)
        )
        if row is None:
            db.commit()
            return None
        token = str(uuid4())
        changed = db.execute(update(PreparedEnvironment).where(PreparedEnvironment.digest==row.digest, PreparedEnvironment.status=='queued').values(
            status='building', attempt=token, lease_until=utcnow()+timedelta(seconds=settings.environment_build_seconds+60)))
        db.commit()
        return (row.digest, row.spec, token) if changed.rowcount else None


def finish_attempt(digest, attempt, *, reused_from=None, **values):
    with SessionLocal() as db:
        if reused_from is not None:
            source = db.scalar(select(PreparedEnvironment).where(
                PreparedEnvironment.digest == reused_from).with_for_update())
            if (source is None or source.status != 'ready' or source.image_id != values['image_id']
                    or (source.inventory or {}).get('cleanup_requested')):
                return False
        env = db.scalar(select(PreparedEnvironment).where(
            PreparedEnvironment.digest == digest).with_for_update())
        if env is not None and (env.inventory or {}).get('cleanup_requested') and 'inventory' in values:
            values['inventory'] = {**values['inventory'], 'cleanup_requested': True}
        result = db.execute(update(PreparedEnvironment).where(PreparedEnvironment.digest==digest,
            PreparedEnvironment.attempt==attempt, PreparedEnvironment.status.in_(['building','probing']),
            PreparedEnvironment.lease_until > utcnow()).values(**values).execution_options(synchronize_session=False))
        db.commit()
        if not result.rowcount:
            raise EnvironmentBuildLeaseLost('Environment build lease lost')
        return True


def reuse_prepared_environment(client, digest, spec, attempt):
    """Verify an earlier image for this Skill without resolving or installing again."""
    if spec != environment_spec(spec['capabilities'], spec['base_image'],
                                python_requirements=spec.get('python_requirements'),
                                python_imports=spec.get('python_imports'), layout=spec.get('layout')):
        return False
    relevant_skills = select(SkillVersion.skill_id).join(SkillEnvironmentBinding).where(
        SkillEnvironmentBinding.environment_digest == digest)
    prior_digests = select(SkillEnvironmentBinding.environment_digest).join(SkillVersion).where(
        SkillVersion.skill_id.in_(relevant_skills))
    with SessionLocal() as db:
        candidates = db.scalars(select(PreparedEnvironment).where(
            PreparedEnvironment.digest.in_(prior_digests),
            PreparedEnvironment.status == 'ready',
            PreparedEnvironment.image_id.is_not(None),
            PreparedEnvironment.spec['base_image'].as_string() == spec['base_image'],
        ).order_by(PreparedEnvironment.updated_at.desc()).limit(12)).all()
    requirements = python_build_requirements(spec)
    requested_names = {canonicalize_name(Requirement(value).name) for value in requirements}
    variable_keys = {'capabilities', 'capability_packages', 'python_requirements', 'python_imports', 'python_policy'}
    fixed = {k: v for k, v in spec.items() if k not in variable_keys}
    deadline = time.monotonic() + 45
    for candidate in candidates:
        if time.monotonic() >= deadline:
            break
        previous = candidate.inventory or {}
        if (previous.get('cleanup_requested')
                or {k: v for k, v in candidate.spec.items() if k not in variable_keys} != fixed
                or candidate.spec.get('python_policy', 1) != spec.get('python_policy', 1)
                or not set(spec['capabilities']).issubset(previous.get('capabilities', []))
                or not requirements_satisfied(requirements, previous)):
            continue
        previous_requests = python_build_requirements(candidate.spec)
        if not {canonicalize_name(Requirement(value).name) for value in previous_requests} <= requested_names:
            continue
        image = candidate.image_id
        try:
            inventory = probe_environment(client, image, spec, attempt, deadline)
            if not requirements_satisfied(requirements, inventory):
                continue
        except Exception as exc:
            logger.info('Prepared image did not satisfy new environment probe digest=%s error=%s', candidate.digest, exc)
            continue
        for key in ('python_lock', 'python_dependency_layout'):
            if key in previous:
                inventory[key] = previous[key]
        inventory.update(python_requirements=spec.get('python_requirements', []),
                         python_imports=spec.get('python_imports', []), python_imports_verified=True,
                         reused_environment_digest=candidate.digest)
        if finish_attempt(digest, attempt, reused_from=candidate.digest, status='ready',
                          image_id=image, inventory=inventory, error_message=None):
            logger.info('Reused environment digest=%s source=%s', digest, candidate.digest)
            return True
    return False


def process_one(client):
    claimed = claim_environment()
    if claimed is None:
        return False
    digest, spec, attempt = claimed
    transient_attempts = 0
    while True:
        try:
            if reuse_prepared_environment(client, digest, spec, attempt):
                return True
            image, inventory = build_environment(client, spec, attempt,
                on_probing=lambda: finish_attempt(digest, attempt, status='probing'))
            finish_attempt(digest, attempt, status='ready', image_id=image, inventory=inventory, error_message=None)
            return True
        except Exception as exc:
            if isinstance(exc, EnvironmentBuildLeaseLost):
                logger.warning('Discarded stale build completion digest=%s', digest)
                return True
            retryable = transient_build_failure(exc)
            if retryable and transient_attempts < MAX_TRANSIENT_RETRIES:
                transient_attempts += 1
                logger.warning(
                    'Transient environment build failure digest=%s attempt=%s retry=%d/%d: %s',
                    digest, attempt, transient_attempts, MAX_TRANSIENT_RETRIES, exc)
                time.sleep(TRANSIENT_RETRY_DELAY_SECONDS)
                try:
                    renew_lease(digest, attempt)
                except Exception:
                    logger.exception('Could not renew build lease digest=%s', digest)
                    return True
                continue
            logger.exception('Environment preparation failed digest=%s', digest)
            try: finish_attempt(digest, attempt, status='failed', error_message=str(exc)[:4000],
                                image_id=None, inventory={'build_failure_retryable': retryable})
            except RuntimeError: logger.warning('Discarded stale build completion digest=%s', digest)
            return True


def cleanup_expired_builds(client):
    with SessionLocal() as db:
        active = set(db.scalars(select(PreparedEnvironment.attempt).where(
            PreparedEnvironment.status.in_(['building', 'probing']), PreparedEnvironment.lease_until > utcnow())))
    for container in client.containers.list(all=True, filters={'label': 'skillgo.environment_build=true'}):
        attempt = (container.labels or {}).get('skillgo.build_attempt')
        if attempt and attempt not in active:
            try:
                container.remove(force=True)
            except Exception:
                logger.exception('Could not reclaim expired builder attempt=%s', attempt)


def main():
    import docker
    if not settings.environment_preparation_enabled:
        raise RuntimeError('Enable environment preparation before starting the controller')
    initialize_schema()
    client = docker.from_env(timeout=30)
    client.ping()
    last_cleanup = 0.0
    while True:
        if time.monotonic() - last_cleanup > 60:
            cleanup_expired_builds(client)
            last_cleanup = time.monotonic()
        busy = process_one(client)
        from .environment_cleanup import cleanup_released_environments
        with SessionLocal() as db:
            cleanup_released_environments(db, client)
        if not busy:
            time.sleep(2)


if __name__ == '__main__':
    logging.basicConfig(level=logging.INFO)
    main()
